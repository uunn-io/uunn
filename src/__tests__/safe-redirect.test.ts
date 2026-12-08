import { describe, it, expect } from 'vitest';
import { safeRedirectPath } from '@/lib/safe-redirect';

describe('safeRedirectPath', () => {
    it('keeps ordinary same-site paths', () => {
        expect(safeRedirectPath('/dashboard')).toBe('/dashboard');
        expect(safeRedirectPath('/messages?union=abc')).toBe('/messages?union=abc');
        expect(safeRedirectPath('/invite/0b6f#abc')).toBe('/invite/0b6f#abc');
        expect(safeRedirectPath('/join/Ab-_9')).toBe('/join/Ab-_9');
    });

    it('falls back for empty or missing values', () => {
        expect(safeRedirectPath(null)).toBe('/dashboard');
        expect(safeRedirectPath(undefined)).toBe('/dashboard');
        expect(safeRedirectPath('')).toBe('/dashboard');
        expect(safeRedirectPath('', '/home')).toBe('/home');
    });

    it('rejects absolute and protocol-relative URLs', () => {
        for (const bad of [
            'https://evil.com',
            'http://evil.com/x',
            '//evil.com',
            '///evil.com',
            'javascript:alert(1)',
            'evil.com',
            'dashboard',
        ]) {
            expect(safeRedirectPath(bad)).toBe('/dashboard');
        }
    });

    it('rejects backslash tricks', () => {
        expect(safeRedirectPath('/\\evil.com')).toBe('/dashboard');
        expect(safeRedirectPath('/\\/evil.com')).toBe('/dashboard');
        expect(safeRedirectPath('/ok\\..\\evil')).toBe('/dashboard');
    });

    it('rejects tab / newline / control characters that browsers strip before parsing', () => {
        // The bypass: "/\t/evil.com" is not "//…" or "/\…" to a naive check,
        // but the browser URL parser deletes the tab and sees "//evil.com".
        expect(new URL('/\t/evil.com', 'https://uunn.io').origin).toBe('https://evil.com');
        for (const bad of ['/\t/evil.com', '/\n/evil.com', '/\r/evil.com', '/\r\n/evil.com', '/\u0000/evil.com', '/a\u007f']) {
            expect(safeRedirectPath(bad)).toBe('/dashboard');
        }
    });

    it('treats percent-encoded sequences as inert path text', () => {
        // Already-encoded values are not decoded again by the browser, so these
        // stay on-site; they just aren't real redirects.
        expect(safeRedirectPath('/%09/evil.com')).toBe('/%09/evil.com');
        expect(safeRedirectPath('/%2F/evil.com')).toBe('/%2F/evil.com');
    });

    it('rejects absurdly long values', () => {
        expect(safeRedirectPath('/' + 'a'.repeat(5000))).toBe('/dashboard');
    });
});
