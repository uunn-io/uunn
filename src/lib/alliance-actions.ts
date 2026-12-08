'use server';

import { supabaseAdmin } from '@/lib/supabase';
import { auth } from '@/auth';
import { rateLimit } from '@/lib/rate-limit';
import { validate, uuid, allianceMessageContent, allianceKeysInput } from '@/lib/validation';
import { RATE_LIMITS } from '@/lib/constants';
import { logError } from '@/lib/log';
import { rowsOf } from '@/lib/db-rows';

// --- Authorization Helpers ---
//
// An alliance only grants anything once BOTH unions have agreed to it
// (status = 'active'). A pending row is just one admin's unilateral proposal,
// so it must never expose the other union's roster, accept key distribution,
// or open a message channel.

type AllianceSides = { union_a_id: string; union_b_id: string };

/** The two unions of an alliance — but only if it exists and is active. */
async function getActiveAlliance(allianceId: string): Promise<AllianceSides | null> {
    if ('error' in validate(uuid, allianceId)) return null;
    const { data } = await supabaseAdmin
        .from('UnionAlliances')
        .select('union_a_id, union_b_id')
        .eq('id', allianceId)
        .eq('status', 'active')
        .maybeSingle();
    return data ?? null;
}

/**
 * The caller's wrapped alliance key, or null if they may not use this
 * alliance. Requires all of: the alliance is active, the caller still belongs
 * to one of the two allied unions, and they hold an AllianceKeys row. Checking
 * current union membership (not just the key row) means that removing someone
 * from their union cuts them off from the alliance channel immediately, even
 * if their key row is still around.
 */
async function getAllianceKeyIfMember(allianceId: string, userId: string): Promise<string | null> {
    const alliance = await getActiveAlliance(allianceId);
    if (!alliance) return null;

    const [{ data: key }, { data: memberships }] = await Promise.all([
        supabaseAdmin
            .from('AllianceKeys')
            .select('encrypted_shared_key')
            .eq('alliance_id', allianceId)
            .eq('user_id', userId)
            .maybeSingle(),
        supabaseAdmin
            .from('Memberships')
            .select('union_id')
            .eq('user_id', userId)
            .in('union_id', [alliance.union_a_id, alliance.union_b_id])
            .limit(1),
    ]);

    if (!key || !memberships || memberships.length === 0) return null;
    return key.encrypted_shared_key;
}

async function verifyAllianceMember(allianceId: string, userId: string): Promise<boolean> {
    return (await getAllianceKeyIfMember(allianceId, userId)) !== null;
}

/**
 * If the alliance is active and the user is an admin of either allied union,
 * return the two union IDs; otherwise null.
 */
async function getAllianceIfAdmin(allianceId: string, userId: string): Promise<AllianceSides | null> {
    const alliance = await getActiveAlliance(allianceId);
    if (!alliance) return null;

    const { data } = await supabaseAdmin
        .from('Memberships')
        .select('role')
        .eq('user_id', userId)
        .in('union_id', [alliance.union_a_id, alliance.union_b_id])
        .eq('role', 'admin')
        .limit(1);
    return data && data.length > 0 ? alliance : null;
}

// --- Alliance Keys ---

export async function setAllianceKeysAction(
    allianceId: string,
    keys: { userId: string; encryptedSharedKey: string }[]
) {
    const session = await auth();
    if (!session?.user?.id) return { error: "Not authenticated" };

    // Only an admin of one of the allied unions can distribute keys, and only
    // once the alliance has actually been accepted.
    const alliance = await getAllianceIfAdmin(allianceId, session.user.id);
    if (!alliance) return { error: "Not authorized — alliance admin only" };

    const keysV = allianceKeysInput.safeParse(keys);
    if (!keysV.success) return { error: "Invalid input" };

    // Every recipient must actually belong to one of the two allied unions —
    // otherwise an admin of one union could grant an outsider access to the
    // other union's private alliance channel.
    const { data: members } = await supabaseAdmin
        .from('Memberships')
        .select('user_id')
        .in('union_id', [alliance.union_a_id, alliance.union_b_id])
        .in('user_id', keys.map(k => k.userId));

    const validUserIds = new Set((members ?? []).map(m => m.user_id));
    if (keys.some(k => !validUserIds.has(k.userId))) {
        return { error: "One or more recipients are not members of either allied union" };
    }

    const rows = keys.map(k => ({
        alliance_id: allianceId,
        user_id: k.userId,
        encrypted_shared_key: k.encryptedSharedKey
    }));

    const { error } = await supabaseAdmin
        .from('AllianceKeys')
        .upsert(rows, { onConflict: 'alliance_id,user_id' });

    if (error) {
        logError('setAllianceKeys failed', error);
        return { error: "Failed to set alliance keys" };
    }
    return { success: true };
}

export async function getMyAllianceKeyAction(allianceId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: "Not authenticated" };

    const encryptedSharedKey = await getAllianceKeyIfMember(allianceId, session.user.id);
    if (!encryptedSharedKey) return { error: "Alliance key not found" };
    return { encryptedSharedKey };
}

// --- Alliance Members (for key distribution) ---

export async function getAllianceMembersAction(allianceId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: "Not authenticated" };

    // Only admins of allied unions can fetch member lists (for key distribution),
    // and only after the alliance is active. Without the status check, any user
    // could create a union, propose an alliance to any other union's ID, and
    // read that union's full roster before its admins had a say.
    const alliance = await getAllianceIfAdmin(allianceId, session.user.id);
    if (!alliance) return { error: "Not authorized — alliance admin only" };

    // Get all members of both unions with their public keys
    const { data: members, error: membersError } = await supabaseAdmin
        .from('Memberships')
        .select('user_id, user:Users(id, username, public_key)')
        .or(`union_id.eq.${alliance.union_a_id},union_id.eq.${alliance.union_b_id}`);

    if (membersError) return { error: "Failed to fetch members" };

    // Deduplicate (user might be in both unions)
    const seen = new Set<string>();
    const unique = rowsOf<{ user_id: string; user: { id: string; username: string; public_key: string } }>(members).filter((m) => {
        if (seen.has(m.user_id)) return false;
        seen.add(m.user_id);
        return true;
    }).map((m) => ({
        userId: m.user.id,
        username: m.user.username,
        publicKey: m.user.public_key
    }));

    return { members: unique };
}

// --- Alliance Messages ---

export async function sendAllianceMessageAction(
    allianceId: string,
    contentBlob: string,
    iv: string,
    id?: string
) {
    const session = await auth();
    if (!session?.user?.id) return { error: "Not authenticated" };

    // Validate input
    const v = validate(allianceMessageContent, { allianceId, contentBlob, iv, id });
    if ('error' in v) return { error: v.error };

    // Verify caller is an alliance member
    if (!await verifyAllianceMember(allianceId, session.user.id)) {
        return { error: "Not authorized — alliance members only" };
    }

    // Rate limit: 30 messages per user per minute
    const { allowed } = rateLimit(`amsg:${session.user.id}`, RATE_LIMITS.MESSAGES.max, RATE_LIMITS.MESSAGES.windowMs);
    if (!allowed) return { error: "Rate limit exceeded. Please slow down." };

    const payload: Record<string, unknown> = {
        alliance_id: allianceId,
        sender_id: session.user.id,
        content_blob: contentBlob,
        iv
    };
    if (id) payload.id = id;

    const { error } = await supabaseAdmin
        .from('AllianceMessages')
        .insert(payload);

    if (error) {
        logError('sendAllianceMessage failed', error);
        return { error: "Failed to send message" };
    }
    return { success: true };
}

export async function getAllianceMessagesAction(allianceId: string, limit = 50, before?: string) {
    const session = await auth();
    if (!session?.user?.id) return { messages: [], hasMore: false };

    if (!await verifyAllianceMember(allianceId, session.user.id)) return { messages: [], hasMore: false };

    let query = supabaseAdmin
        .from('AllianceMessages')
        .select(`
            id,
            content_blob,
            iv,
            sender_id,
            created_at,
            sender:Users (username)
        `)
        .eq('alliance_id', allianceId)
        .order('created_at', { ascending: false })
        .limit(limit + 1);

    if (before) {
        query = query.lt('created_at', before);
    }

    const { data, error } = await query;

    if (error || !data) return { messages: [], hasMore: false };

    const hasMore = data.length > limit;
    const trimmed = hasMore ? data.slice(0, limit) : data;

    const messages = rowsOf<{ id: string; content_blob: string; iv: string; sender_id: string; sender: { username: string }; created_at: string }>(trimmed).reverse().map((m) => ({
        id: m.id,
        ciphertext: m.content_blob,
        iv: m.iv,
        senderId: m.sender_id,
        senderName: m.sender.username,
        createdAt: m.created_at
    }));

    return { messages, hasMore };
}

// --- Get user's alliances with keys ---

export async function getMyAlliancesAction() {
    const session = await auth();
    if (!session?.user?.id) return [];

    // Get all alliances where the user has a key
    const { data: keys, error: keysError } = await supabaseAdmin
        .from('AllianceKeys')
        .select(`
            alliance_id,
            encrypted_shared_key,
            alliance:UnionAlliances (
                id,
                status,
                union_a:Unions!union_a_id(id, name),
                union_b:Unions!union_b_id(id, name)
            )
        `)
        .eq('user_id', session.user.id);

    if (keysError || !keys) return [];

    // A key row alone isn't enough: the user must still belong to one of the
    // two allied unions (see getAllianceKeyIfMember).
    const { data: memberships } = await supabaseAdmin
        .from('Memberships')
        .select('union_id')
        .eq('user_id', session.user.id);
    const myUnionIds = new Set(rowsOf<{ union_id: string }>(memberships).map((m) => m.union_id));

    type KeyRow = {
        alliance_id: string;
        encrypted_shared_key: string;
        alliance: { id: string; status: string; union_a: { id: string; name: string }; union_b: { id: string; name: string } } | null;
    };
    return rowsOf<KeyRow>(keys)
        .filter((k) => k.alliance?.status === 'active')
        .filter((k) => myUnionIds.has(k.alliance!.union_a.id) || myUnionIds.has(k.alliance!.union_b.id))
        .map((k) => ({
            allianceId: k.alliance_id,
            encryptedSharedKey: k.encrypted_shared_key,
            unionA: k.alliance!.union_a,
            unionB: k.alliance!.union_b,
            name: `${k.alliance!.union_a.name} + ${k.alliance!.union_b.name}`
        }));
}
