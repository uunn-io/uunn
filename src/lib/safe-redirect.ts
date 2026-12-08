/**
 * Validate a post-login `redirectTo` value so it can only ever point at a
 * path on this site.
 *
 * A plain `startsWith('/')` check is not enough. Browsers strip tab, CR and LF
 * characters when parsing a URL, so `"/\t/evil.com"` passes a check for
 * "starts with / but not //" and is then resolved as `//evil.com` — a
 * protocol-relative link to another site. So we reject control characters and
 * backslashes outright, and as a second line of defense resolve the value
 * against a dummy origin and require it to stay on that origin.
 */
const CONTROL_OR_BACKSLASH = /[\u0000-\u001f\u007f\\]/;

export function safeRedirectPath(raw: string | null | undefined, fallback = '/dashboard'): string {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return fallback;
    if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
    if (CONTROL_OR_BACKSLASH.test(raw)) return fallback;

    try {
        const base = 'http://redirect-check.invalid';
        const resolved = new URL(raw, base);
        if (resolved.origin !== base) return fallback;
    } catch {
        return fallback;
    }
    return raw;
}
