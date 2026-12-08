/**
 * Shared Sentry `beforeSend` scrubber (client, server and edge).
 *
 * uunn is a zero-knowledge app: error reports must not carry user content or
 * anything that works as a credential. Besides the obvious (bodies, cookies,
 * breadcrumbs), URLs are a leak path here:
 *
 *   - `/join/<code>`  — the union invite code is in the path.
 *   - `/invite/<id>#<key>` — the fragment holds the invite's private key. The
 *     browser SDK builds `request.url` from `location.href`, which includes
 *     the fragment.
 *   - `/login?redirectTo=…` — can carry either of the above.
 *
 * So every URL-shaped field is reduced to origin + path, with the invite
 * segments replaced by a placeholder.
 */

// Loosely typed on purpose: the three Sentry entry points (browser, node, edge)
// each have their own event type, and we only touch these fields.
interface ScrubbableEvent {
    user?: { ip_address?: unknown; email?: unknown; username?: unknown };
    request?: {
        url?: string;
        data?: unknown;
        cookies?: unknown;
        query_string?: unknown;
        headers?: Record<string, string>;
    };
    breadcrumbs?: unknown;
    extra?: unknown;
    contexts?: Record<string, unknown>;
    transaction?: string;
}

const REDACTED = '[redacted]';

// Request headers that can repeat a URL or carry credentials.
const SENSITIVE_HEADERS = new Set(['cookie', 'authorization', 'referer', 'referrer', 'origin']);

/** Replace the secret-bearing segment of /join/<code> and /invite/<id>. */
function redactPath(path: string): string {
    return path.replace(/^(\/(?:join|invite)\/)[^/]+/, `$1${REDACTED}`);
}

/**
 * Reduce a URL (absolute or just a path) to its origin and path: no query, no
 * fragment, invite segments redacted.
 */
export function scrubUrl(url: string): string {
    try {
        const u = new URL(url);
        return `${u.origin}${redactPath(u.pathname)}`;
    } catch {
        // Not an absolute URL (e.g. a bare path, or a route name).
        return redactPath(url.split(/[?#]/)[0] ?? '');
    }
}

export function scrubSentryEvent<T extends ScrubbableEvent>(event: T): T {
    if (event.user) {
        delete event.user.ip_address;
        delete event.user.email;
        delete event.user.username;
    }

    if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (typeof event.request.url === 'string') {
            event.request.url = scrubUrl(event.request.url);
        }
        const headers = event.request.headers;
        if (headers) {
            for (const name of Object.keys(headers)) {
                if (SENSITIVE_HEADERS.has(name.toLowerCase())) delete headers[name];
            }
        }
    }

    if (typeof event.transaction === 'string') {
        event.transaction = scrubUrl(event.transaction);
    }

    // Breadcrumbs often capture decrypted state; free-form context may hold
    // user content.
    delete event.breadcrumbs;
    delete event.extra;
    delete event.contexts?.state;

    return event;
}
