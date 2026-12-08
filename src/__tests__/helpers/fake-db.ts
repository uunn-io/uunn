/**
 * A tiny in-memory stand-in for the Supabase service-role client, for testing
 * server actions whose only access control is the code itself (RLS is bypassed
 * by that client). It supports just the query methods the actions use.
 *
 * Use it from a test like:
 *
 *   vi.mock('@/lib/supabase', async () => {
 *       const { from } = await import('./helpers/fake-db');
 *       return { supabaseAdmin: { from }, supabase: { from } };
 *   });
 *
 * and seed `db.TableName = [ ...rows ]` before calling an action. Embedded
 * relations (`user:Users(...)`) are not joined; seed the embedded object on
 * the row instead.
 */

export type Row = Record<string, unknown>;

export const db: Record<string, Row[]> = {};
export const upserts: Row[][] = [];

export function resetDb() {
    for (const k of Object.keys(db)) delete db[k];
    upserts.length = 0;
}

export function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'delete' | 'update' = 'select';
    let patch: Row = {};
    let limitN: number | undefined;

    const run = () => {
        const all = db[table] ?? [];
        let out = all.filter((r) => filters.every((f) => f(r)));
        if (op === 'delete') {
            db[table] = all.filter((r) => !out.includes(r));
            return { data: null, error: null };
        }
        if (op === 'update') {
            out.forEach((r) => Object.assign(r, patch));
            return { data: null, error: null };
        }
        if (limitN !== undefined) out = out.slice(0, limitN);
        return { data: out, error: null };
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = {
        select: () => b,
        order: () => b,
        lt: () => b,
        eq: (col: string, val: unknown) => { filters.push((r) => r[col] === val); return b; },
        in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return b; },
        // PostgREST "or" syntax: "union_a_id.eq.X,union_b_id.eq.X"
        or: (expr: string) => {
            const parts = expr.split(',').map((p) => p.split('.'));
            filters.push((r) => parts.some(([col, , val]) => r[col] === val));
            return b;
        },
        limit: (n: number) => { limitN = n; return b; },
        delete: () => { op = 'delete'; return b; },
        update: (p: Row) => { op = 'update'; patch = p; return b; },
        maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
        single: async () => {
            const first = run().data?.[0];
            return first ? { data: first, error: null } : { data: null, error: { message: 'no rows' } };
        },
        insert: async (row: Row | Row[]) => {
            const added = (Array.isArray(row) ? row : [row]).map((r) =>
                // Mimic the embedded sender the real query joins in.
                'sender_id' in r ? { ...r, sender: { username: 'tester' } } : r);
            db[table] = [...(db[table] ?? []), ...added];
            return { error: null };
        },
        upsert: async (rows: Row[]) => { upserts.push(rows); return { error: null }; },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(run()).then(resolve, reject),
    };
    return b;
}
