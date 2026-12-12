// A tiny in-memory MODEL of the three control tables (not Postgres): only the query shapes lib/server/control-state.ts uses. `missing` makes every call answer the
// "relation does not exist" error, and `broken` answers a generic failure, so the not-installed and unreadable paths are exercised. Protocol evidence only.
type Row = Record<string, unknown>;
export function makeControlFake() {
  const t: Record<string, Row[]> = { control_armings: [], control_receipts: [], control_pairings: [] };
  const state = { mode: "ok" as "ok" | "missing" | "broken", claimYields: 0 };
  const err = () => (state.mode === "missing" ? { code: "42P01", message: 'relation "x" does not exist' } : state.mode === "broken" ? { code: "XX000", message: "boom" } : null);
  const chain = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "update" | "insert" = "select";
    let patch: Row = {};
    let lim = 1000;
    let order: { col: string; asc: boolean } | null = null;
    let wantRows = false;
    const run = async () => {
      const e = err();
      if (e) return { data: null, error: e };
      const rows = t[table];
      if (op === "insert") return { data: null, error: null };
      if (op === "update" && state.claimYields > 0) { state.claimYields--; await Promise.resolve(); } // interleave; the match + write below is then one synchronous step, like a conditional UPDATE
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        hit.forEach((r) => Object.assign(r, patch));
        return { data: wantRows ? hit.map((r) => ({ id: r.id })) : null, error: null };
      }
      const out = [...hit];
      if (order) out.sort((a, b) => (String(a[order!.col]) < String(b[order!.col]) ? -1 : 1) * (order!.asc ? 1 : -1));
      return { data: out.slice(0, lim), error: null };
    };
    const api: Record<string, unknown> = {
      select: () => { wantRows = true; return api; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return api; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return api; },
      order: (col: string, o?: { ascending?: boolean }) => { order = { col, asc: o?.ascending !== false }; return api; },
      limit: (n: number) => { lim = n; return api; },
      update: (p: Row) => { op = "update"; patch = p; wantRows = false; return api; },
      insert: (row: Row) => { op = "insert"; const e = err(); if (!e) t[table].push({ ...row }); return api; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    };
    return api;
  };
  const client = { from: (table: string) => chain(table) } as never;
  return { client, tables: t, state, reset() { for (const k of Object.keys(t)) t[k] = []; state.mode = "ok"; state.claimYields = 0; } };
}
