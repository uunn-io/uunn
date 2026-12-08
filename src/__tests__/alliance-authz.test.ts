import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Authorization tests for the alliance server actions.
 *
 * These actions run with the service-role Supabase client (RLS bypassed), so
 * the checks in the code are the only thing protecting alliance data. The
 * database is replaced with a tiny in-memory fake that supports just the query
 * methods the actions use.
 */

vi.mock('@/lib/supabase', async () => {
    const { from } = await import('./helpers/fake-db');
    return { supabaseAdmin: { from }, supabase: { from } };
});
vi.mock('@/lib/activity', () => ({ recordActivity: vi.fn(async () => {}) }));
vi.mock('@/auth', () => ({ auth: vi.fn() }));

import { auth } from '@/auth';
import { db, upserts, resetDb } from './helpers/fake-db';
import {
    getAllianceMembersAction,
    setAllianceKeysAction,
    getMyAllianceKeyAction,
    getMyAlliancesAction,
    sendAllianceMessageAction,
    getAllianceMessagesAction,
} from '@/lib/alliance-actions';
import {
    requestAllianceAction,
    respondToAllianceRequestAction,
    deleteMemberAction,
} from '@/lib/union-actions';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const UNION_A = id(1);
const UNION_B = id(2);
const UNION_C = id(3); // a union that is not part of the alliance
const ALLIANCE = id(10);
const ADMIN_A = id(100); // admin of A
const ADMIN_B = id(101); // admin of B
const MEMBER_A = id(102); // plain member of A
const OUTSIDER = id(103); // belongs to no union in the alliance
const ATTACKER = id(104); // admin of their own union C

function signIn(userId: string) {
    (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ user: { id: userId, name: 'tester' } });
}

function seed(allianceStatus: 'pending' | 'active') {
    db.Unions = [{ id: UNION_A }, { id: UNION_B }, { id: UNION_C }];
    db.Memberships = [
        { user_id: ADMIN_A, union_id: UNION_A, role: 'admin', user: { id: ADMIN_A, username: 'admin-a', public_key: 'pk-a' } },
        { user_id: MEMBER_A, union_id: UNION_A, role: 'member', user: { id: MEMBER_A, username: 'member-a', public_key: 'pk-m' } },
        { user_id: ADMIN_B, union_id: UNION_B, role: 'admin', user: { id: ADMIN_B, username: 'admin-b', public_key: 'pk-b' } },
        { user_id: ATTACKER, union_id: UNION_C, role: 'admin', user: { id: ATTACKER, username: 'attacker', public_key: 'pk-x' } },
    ];
    db.UnionAlliances = [{
        id: ALLIANCE,
        union_a_id: UNION_A,
        union_b_id: UNION_B,
        initiated_by_union_id: UNION_A,
        status: allianceStatus,
    }];
    db.AllianceKeys = [
        { alliance_id: ALLIANCE, user_id: ADMIN_A, encrypted_shared_key: 'key-admin-a', alliance: allianceRow(allianceStatus) },
        { alliance_id: ALLIANCE, user_id: MEMBER_A, encrypted_shared_key: 'key-member-a', alliance: allianceRow(allianceStatus) },
        // Holds a key but no longer belongs to either allied union.
        { alliance_id: ALLIANCE, user_id: OUTSIDER, encrypted_shared_key: 'key-outsider', alliance: allianceRow(allianceStatus) },
    ];
    db.AllianceMessages = [{
        id: id(500), alliance_id: ALLIANCE, content_blob: 'ct', iv: 'iv', sender_id: ADMIN_A,
        created_at: '2026-01-01T00:00:00Z', sender: { username: 'admin-a' },
    }];
    db.Users = [{ id: MEMBER_A, username: 'member-a' }];
}

function allianceRow(status: string) {
    return {
        id: ALLIANCE,
        status,
        union_a: { id: UNION_A, name: 'A' },
        union_b: { id: UNION_B, name: 'B' },
    };
}

beforeEach(() => {
    resetDb();
    vi.clearAllMocks();
});

describe('pending alliances grant nothing', () => {
    beforeEach(() => seed('pending'));

    it('does not reveal the roster of either union to the proposing admin', async () => {
        signIn(ADMIN_A);
        const res = await getAllianceMembersAction(ALLIANCE);
        expect(res).toEqual({ error: 'Not authorized — alliance admin only' });
    });

    it('does not let an unrelated admin read a roster by proposing an alliance', async () => {
        // The attack: create a union, propose an alliance with someone else's
        // union, then list that union's members. Simulate the row it creates.
        db.UnionAlliances = [{
            id: ALLIANCE, union_a_id: UNION_B, union_b_id: UNION_C,
            initiated_by_union_id: UNION_C, status: 'pending',
        }];
        signIn(ATTACKER);
        const res = await getAllianceMembersAction(ALLIANCE);
        expect(res).toEqual({ error: 'Not authorized — alliance admin only' });
    });

    it('does not accept key distribution', async () => {
        signIn(ADMIN_A);
        const res = await setAllianceKeysAction(ALLIANCE, [{ userId: ADMIN_B, encryptedSharedKey: 'k' }]);
        expect(res).toEqual({ error: 'Not authorized — alliance admin only' });
        expect(upserts).toHaveLength(0);
    });

    it('does not open the message channel', async () => {
        signIn(ADMIN_A);
        const sent = await sendAllianceMessageAction(ALLIANCE, 'ct', 'iv');
        expect(sent).toEqual({ error: 'Not authorized — alliance members only' });
        const read = await getAllianceMessagesAction(ALLIANCE);
        expect(read.messages).toEqual([]);
    });
});

describe('active alliances', () => {
    beforeEach(() => seed('active'));

    it('lets an admin of either side list both rosters', async () => {
        signIn(ADMIN_B);
        const res = await getAllianceMembersAction(ALLIANCE);
        expect('members' in res && res.members?.map((m) => m.userId).sort()).toEqual(
            [ADMIN_A, ADMIN_B, MEMBER_A].sort(),
        );
    });

    it('rejects a plain member asking for the roster', async () => {
        signIn(MEMBER_A);
        const res = await getAllianceMembersAction(ALLIANCE);
        expect(res).toEqual({ error: 'Not authorized — alliance admin only' });
    });

    it('stores keys for members of the allied unions', async () => {
        signIn(ADMIN_A);
        const res = await setAllianceKeysAction(ALLIANCE, [
            { userId: MEMBER_A, encryptedSharedKey: 'k1' },
            { userId: ADMIN_B, encryptedSharedKey: 'k2' },
        ]);
        expect(res).toEqual({ success: true });
        expect(upserts).toHaveLength(1);
    });

    it('refuses to give an outsider a key', async () => {
        signIn(ADMIN_A);
        const res = await setAllianceKeysAction(ALLIANCE, [{ userId: OUTSIDER, encryptedSharedKey: 'k' }]);
        expect('error' in res).toBe(true);
        expect(upserts).toHaveLength(0);
    });

    it('rejects malformed key batches', async () => {
        signIn(ADMIN_A);
        expect(await setAllianceKeysAction(ALLIANCE, [])).toEqual({ error: 'Invalid input' });
        expect(await setAllianceKeysAction(ALLIANCE, [{ userId: 'not-a-uuid', encryptedSharedKey: 'k' }]))
            .toEqual({ error: 'Invalid input' });
    });

    it('rejects a malformed alliance id without querying', async () => {
        signIn(ADMIN_A);
        expect(await getAllianceMembersAction('x')).toEqual({ error: 'Not authorized — alliance admin only' });
    });

    it('lets a current member use the channel', async () => {
        signIn(MEMBER_A);
        expect(await getMyAllianceKeyAction(ALLIANCE)).toEqual({ encryptedSharedKey: 'key-member-a' });
        expect(await sendAllianceMessageAction(ALLIANCE, 'ct', 'iv')).toEqual({ success: true });
        expect((await getAllianceMessagesAction(ALLIANCE)).messages).toHaveLength(2);
        expect(await getMyAlliancesAction()).toHaveLength(1);
    });

    it('cuts off someone who holds a key but is no longer in either union', async () => {
        signIn(OUTSIDER);
        expect(await getMyAllianceKeyAction(ALLIANCE)).toEqual({ error: 'Alliance key not found' });
        expect(await sendAllianceMessageAction(ALLIANCE, 'ct', 'iv'))
            .toEqual({ error: 'Not authorized — alliance members only' });
        expect((await getAllianceMessagesAction(ALLIANCE)).messages).toEqual([]);
        expect(await getMyAlliancesAction()).toEqual([]);
    });
});

describe('removing a member', () => {
    beforeEach(() => seed('active'));

    const keyOwners = () => (db.AllianceKeys ?? []).map((k) => k.user_id);

    it('drops their alliance keys and locks them out', async () => {
        signIn(ADMIN_A);
        expect(await deleteMemberAction(UNION_A, MEMBER_A)).toEqual({ success: true });

        expect(keyOwners()).not.toContain(MEMBER_A);
        expect(keyOwners()).toContain(ADMIN_A); // unrelated keys untouched

        signIn(MEMBER_A);
        expect(await getMyAllianceKeyAction(ALLIANCE)).toEqual({ error: 'Alliance key not found' });
        expect((await getAllianceMessagesAction(ALLIANCE)).messages).toEqual([]);
    });

    it('keeps access for someone who is also a member of the other allied union', async () => {
        db.Memberships.push({ user_id: MEMBER_A, union_id: UNION_B, role: 'member' });
        signIn(ADMIN_A);
        await deleteMemberAction(UNION_A, MEMBER_A);

        expect(keyOwners()).toContain(MEMBER_A);
        signIn(MEMBER_A);
        expect(await getMyAllianceKeyAction(ALLIANCE)).toEqual({ encryptedSharedKey: 'key-member-a' });
    });

    it('rejects malformed ids', async () => {
        signIn(ADMIN_A);
        expect(await deleteMemberAction('nope', MEMBER_A)).toEqual({ error: 'Invalid ID format' });
        expect(await deleteMemberAction(UNION_A, 'nope')).toEqual({ error: 'Invalid ID format' });
    });
});

describe('requestAllianceAction', () => {
    beforeEach(() => {
        seed('active');
        db.UnionAlliances = [];
    });

    it('requires admin of the initiating union', async () => {
        signIn(MEMBER_A);
        expect(await requestAllianceAction(UNION_A, UNION_B)).toEqual({ error: 'Not authorized — admin only' });
    });

    it('rejects malformed ids, self-alliances and unknown targets', async () => {
        signIn(ADMIN_A);
        expect(await requestAllianceAction('x', UNION_B)).toEqual({ error: 'Invalid ID format' });
        expect(await requestAllianceAction(UNION_A, 'x')).toEqual({ error: 'Invalid ID format' });
        expect(await requestAllianceAction(UNION_A, UNION_A)).toEqual({ error: 'A union cannot ally with itself' });
        expect(await requestAllianceAction(UNION_A, id(999))).toEqual({ error: 'Union not found' });
    });
});

describe('respondToAllianceRequestAction', () => {
    it('cannot be used to reject (delete) an alliance that is already active', async () => {
        seed('active');
        signIn(ADMIN_B); // responder side
        expect(await respondToAllianceRequestAction(ALLIANCE, false)).toEqual({ error: 'Request already processed' });
        expect(db.UnionAlliances).toHaveLength(1);
    });

    it('still lets the responding admin accept a pending proposal', async () => {
        seed('pending');
        signIn(ADMIN_B);
        expect(await respondToAllianceRequestAction(ALLIANCE, true)).toEqual({ success: true });
    });

    it('rejects a malformed request id', async () => {
        seed('pending');
        signIn(ADMIN_B);
        expect(await respondToAllianceRequestAction('x', true)).toEqual({ error: 'Invalid ID format' });
    });
});
