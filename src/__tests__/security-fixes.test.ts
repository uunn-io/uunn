import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Regression tests for three smaller server-action fixes:
 *  - updateUnionSettingsAction must only write validated fields
 *  - the Gemini endpoints must cap input and rate-limit per user
 *  - getVaultAction must give a signed-in person their own vault and nobody anything else
 */

const generateContent = vi.fn(async () => ({ response: { text: () => 'drafted text' } }));

vi.mock('@/lib/supabase', async () => {
    const { from } = await import('./helpers/fake-db');
    return { supabaseAdmin: { from }, supabase: { from } };
});
vi.mock('@/lib/activity', () => ({ recordActivity: vi.fn(async () => {}) }));
vi.mock('@/auth', () => ({ auth: vi.fn(), signIn: vi.fn() }));
// actions.ts imports AuthError; the real package needs Next's runtime to load.
vi.mock('next-auth', () => ({ AuthError: class AuthError extends Error {} }));
vi.mock('@/lib/request-meta', () => ({ getClientIp: vi.fn(async () => '203.0.113.7') }));
vi.mock('next-intl/server', () => ({ getLocale: vi.fn(async () => 'en') }));
vi.mock('@google/generative-ai', () => ({
    GoogleGenerativeAI: class {
        getGenerativeModel() {
            return { generateContent };
        }
    },
}));

import { auth } from '@/auth';
import { db, resetDb } from './helpers/fake-db';
import { updateUnionSettingsAction } from '@/lib/union-actions';
import { generateDocumentDraftAction, formalizeDocumentAction } from '@/lib/document-actions';
import { getVaultAction } from '@/lib/actions';
import { RATE_LIMITS } from '@/lib/constants';
import { AI_MAX_DOCUMENT_CHARS } from '@/lib/validation';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function signIn(userId: string) {
    (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ user: { id: userId, name: 'tester' } });
}

beforeEach(() => {
    resetDb();
    generateContent.mockClear();
    process.env.GEMINI_API_KEY = 'test-key';
});

describe('updateUnionSettingsAction', () => {
    const UNION = id(1);
    const ADMIN = id(100);

    beforeEach(() => {
        db.Unions = [{
            id: UNION, name: 'Original', location: 'Austin', description: 'old', is_public: false,
            creator_id: ADMIN, invite_code: 'real-code', invite_code_hash: 'real-hash',
            invite_key_blob: 'real-blob', invite_key_salt: 'real-salt',
        }];
        db.Memberships = [{ user_id: ADMIN, union_id: UNION, role: 'admin' }];
        signIn(ADMIN);
    });

    it('updates the allowed fields', async () => {
        const res = await updateUnionSettingsAction(UNION, { location: 'Dallas', is_public: true });
        expect(res).toEqual({ success: true });
        expect(db.Unions[0]).toMatchObject({ location: 'Dallas', is_public: true, description: 'old' });
    });

    it('ignores columns that are not part of the settings schema', async () => {
        const hostile = {
            location: 'Dallas',
            creator_id: id(666),
            invite_code: 'attacker-code',
            invite_code_hash: 'attacker-hash',
            invite_key_blob: 'attacker-blob',
            name: 'Renamed',
        } as unknown as Parameters<typeof updateUnionSettingsAction>[1];

        expect(await updateUnionSettingsAction(UNION, hostile)).toEqual({ success: true });
        expect(db.Unions[0]).toMatchObject({
            location: 'Dallas',
            name: 'Original',
            creator_id: ADMIN,
            invite_code: 'real-code',
            invite_code_hash: 'real-hash',
            invite_key_blob: 'real-blob',
        });
    });

    it('is a no-op for an empty change set', async () => {
        const before = JSON.stringify(db.Unions);
        expect(await updateUnionSettingsAction(UNION, {})).toEqual({ success: true });
        expect(JSON.stringify(db.Unions)).toBe(before);
    });

    it('still requires admin', async () => {
        const MEMBER = id(101);
        db.Memberships.push({ user_id: MEMBER, union_id: UNION, role: 'member' });
        signIn(MEMBER);
        expect(await updateUnionSettingsAction(UNION, { location: 'Dallas' })).toEqual({ error: 'Not authorized' });
        expect(db.Unions[0]).toMatchObject({ location: 'Austin' });
    });
});

describe('Gemini endpoints', () => {
    const validData = {
        title: 'Petition', date: '2026-01-01', narrative: 'We want a raise.', solution: '5%',
        voteThreshold: '50%', voteDate: '', memberMessage: '', unionName: 'Local 1',
    };

    it('drafts a document for valid input', async () => {
        signIn(id(200));
        expect(await generateDocumentDraftAction('petition', validData)).toEqual({ draft: 'drafted text' });
        expect(generateContent).toHaveBeenCalledTimes(1);
    });

    it('rejects oversized draft input without calling Gemini', async () => {
        signIn(id(201));
        const res = await generateDocumentDraftAction('petition', { ...validData, narrative: 'x'.repeat(10_001) });
        expect(res).toEqual({ error: 'Invalid input' });
        const res2 = await generateDocumentDraftAction('t'.repeat(101), validData);
        expect(res2).toEqual({ error: 'Invalid input' });
        expect(generateContent).not.toHaveBeenCalled();
    });

    it('rejects oversized or empty documents without calling Gemini', async () => {
        signIn(id(202));
        expect(await formalizeDocumentAction('a'.repeat(AI_MAX_DOCUMENT_CHARS + 1)))
            .toEqual({ error: 'Document content is too long' });
        expect(await formalizeDocumentAction('   ')).toEqual({ error: 'Document content is empty' });
        expect(generateContent).not.toHaveBeenCalled();
    });

    it('still requires a session', async () => {
        (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        expect(await formalizeDocumentAction('hello')).toEqual({ error: 'Not authenticated' });
        expect(await generateDocumentDraftAction('petition', validData)).toEqual({ error: 'Not authenticated' });
    });

    it('rate-limits each user across both endpoints', async () => {
        signIn(id(203));
        const { max } = RATE_LIMITS.AI_REQUESTS;
        for (let i = 0; i < max; i++) {
            const res = i % 2 === 0
                ? await generateDocumentDraftAction('petition', validData)
                : await formalizeDocumentAction('some text');
            expect(res).toHaveProperty('draft');
        }
        const msg = { error: 'Too many AI requests. Please try again later.' };
        expect(await generateDocumentDraftAction('petition', validData)).toEqual(msg);
        expect(await formalizeDocumentAction('some text')).toEqual(msg);
        expect(generateContent).toHaveBeenCalledTimes(max);

        // A different user is unaffected.
        signIn(id(204));
        expect(await formalizeDocumentAction('some text')).toHaveProperty('draft');
    });
});

describe('getVaultAction', () => {
    const ME = id(100);
    const SOMEONE = id(200);
    const mine = { id: ME, username: 'me', encrypted_vault: 'my-vault', vault_salt: 'bXk=', public_key: 'my-key' };
    const theirs = { id: SOMEONE, username: 'victim', encrypted_vault: 'their-vault', vault_salt: 'dGg=', public_key: 'their-key' };

    beforeEach(() => {
        db.Users = [theirs, mine];
    });

    it('gives nothing to someone who is not signed in', async () => {
        (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        expect(await getVaultAction()).toBeNull();
    });

    it('gives a signed-in person their own vault', async () => {
        signIn(ME);
        expect(await getVaultAction()).toEqual({ encryptedVault: 'my-vault', vaultSalt: 'bXk=', publicKey: 'my-key' });
    });

    it('cannot be asked for another person\'s vault, whatever is sent with the call', async () => {
        const call = getVaultAction as unknown as (who: string) => ReturnType<typeof getVaultAction>;
        signIn(ME);
        expect((await call('victim'))?.encryptedVault).toBe('my-vault');
        (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        expect(await call('victim')).toBeNull();
    });

    it('gives nothing for an account that has no vault, or no longer exists', async () => {
        db.Users = [{ id: ME, username: 'me', encrypted_vault: null, vault_salt: null, public_key: null }];
        signIn(ME);
        expect(await getVaultAction()).toBeNull();
        db.Users = [];
        expect(await getVaultAction()).toBeNull();
    });
});

describe('membership helpers', () => {
    it('are not server actions: a browser cannot ask who belongs to a union', () => {
        const source = readFileSync(join(process.cwd(), 'src/lib/auth-helpers.ts'), 'utf8');
        // The directive only counts when it is the first statement, comments aside.
        const firstStatement = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').trim();
        expect(firstStatement.startsWith("'use server'") || firstStatement.startsWith('"use server"')).toBe(false);
        expect(source).not.toMatch(/^\s*['"]use server['"]/m);
    });
});

