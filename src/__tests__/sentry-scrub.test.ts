import { describe, it, expect } from 'vitest';
import { scrubSentryEvent, scrubUrl } from '@/lib/sentry-scrub';

describe('scrubUrl', () => {
    it('drops query and fragment', () => {
        expect(scrubUrl('https://uunn.io/messages?union=abc#frag')).toBe('https://uunn.io/messages');
    });

    it('redacts the invite code in /join/<code>', () => {
        expect(scrubUrl('https://uunn.io/join/AbC123xyz')).toBe('https://uunn.io/join/[redacted]');
    });

    it('redacts the invite id and drops the key fragment on /invite/<id>#<key>', () => {
        expect(scrubUrl('https://uunn.io/invite/0b6f-aa#eyJrdHkiOiJSU0EifQ==')).toBe('https://uunn.io/invite/[redacted]');
    });

    it('drops a key smuggled through /login?redirectTo=', () => {
        const url = 'https://uunn.io/login?redirectTo=%2Finvite%2Fabc%23SECRETKEY';
        expect(scrubUrl(url)).toBe('https://uunn.io/login');
    });

    it('handles bare paths and route names', () => {
        expect(scrubUrl('/join/AbC123?x=1')).toBe('/join/[redacted]');
        expect(scrubUrl('/dashboard')).toBe('/dashboard');
    });

    it('leaves ordinary pages alone', () => {
        expect(scrubUrl('https://uunn.io/documents/123')).toBe('https://uunn.io/documents/123');
    });
});

describe('scrubSentryEvent', () => {
    const makeEvent = () => ({
        user: { ip_address: '1.2.3.4', email: 'a@b.c', username: 'sam', id: 'keep' },
        request: {
            url: 'https://uunn.io/invite/abc#SECRETKEY',
            data: { password: 'hunter2' },
            cookies: { session: 'x' },
            query_string: 'redirectTo=%2Finvite%2Fabc%23SECRETKEY',
            headers: {
                Cookie: 'session=x',
                Authorization: 'Bearer y',
                Referer: 'https://uunn.io/login?redirectTo=%2Finvite%2Fabc%23SECRETKEY',
                'User-Agent': 'test',
            },
        },
        transaction: '/join/AbC123?x=1',
        breadcrumbs: [{ message: 'decrypted text' }],
        extra: { content: 'plaintext' },
        contexts: { state: { a: 1 }, os: { name: 'mac' } },
    });

    it('strips user identifiers, bodies, cookies, breadcrumbs and extras', () => {
        const e = scrubSentryEvent(makeEvent());
        expect(e.user).toEqual({ id: 'keep' });
        expect(e.request).not.toHaveProperty('data');
        expect(e.request).not.toHaveProperty('cookies');
        expect(e.request).not.toHaveProperty('query_string');
        expect(e).not.toHaveProperty('breadcrumbs');
        expect(e).not.toHaveProperty('extra');
        expect(e.contexts).toEqual({ os: { name: 'mac' } });
    });

    it('scrubs the request URL and transaction name', () => {
        const e = scrubSentryEvent(makeEvent());
        expect(e.request.url).toBe('https://uunn.io/invite/[redacted]');
        expect(e.transaction).toBe('/join/[redacted]');
    });

    it('removes headers that carry credentials or repeat the URL, keeps the rest', () => {
        const e = scrubSentryEvent(makeEvent());
        expect(e.request.headers).toEqual({ 'User-Agent': 'test' });
        expect(JSON.stringify(e)).not.toContain('SECRETKEY');
    });

    it('tolerates sparse events', () => {
        expect(scrubSentryEvent({})).toEqual({});
        expect(scrubSentryEvent({ request: {} })).toEqual({ request: {} });
    });
});
