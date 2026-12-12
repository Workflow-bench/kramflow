import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "@/lib/form-config";
vi.mock("server-only", () => ({}));

// R1 F4: the form-fields save and reset are conditional on the baseline the client read. This is a MODEL of one conditional UPDATE (filters evaluated and applied in one synchronous step), NOT Postgres:
// it proves the route's contract (what it asks the database to do and what it answers), not that a real database serialises two writers.
const db = vi.hoisted(() => ({ row: { id: "e1", name: "Event", form_config: null as Record<string, unknown> | null }, history: [] as unknown[], writes: 0, failRead: false, beforeUpdate: null as null | (() => void) }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ eventId: e, userId: "owner-a", role: "owner" }) }));
vi.mock("@/lib/server/object-history", () => ({ appendHistory: async (_d: unknown, e: unknown) => { db.history.push(e); return "recorded"; } }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Owner A" }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const filters: Array<(r: typeof db.row) => boolean> = [];
      let patch: Record<string, unknown> | null = null;
      const path = (r: typeof db.row, col: string) => (col === "form_config" ? r.form_config : col.startsWith("form_config->>") ? ((r.form_config ?? {}) as Record<string, unknown>)[col.slice(14)] ?? null : (r as Record<string, unknown>)[col]);
      const q: Record<string, unknown> = {
        select: () => q, eq: (c: string, v: unknown) => { filters.push((r) => path(r, c) === v); return q; },
        is: (c: string, v: null) => { filters.push((r) => (path(r, c) ?? null) === v); return q; },
        not: (c: string, _op: string, v: null) => { filters.push((r) => (path(r, c) ?? null) !== v); return q; },
        update: (p: Record<string, unknown>) => { patch = p; return q; },
        maybeSingle: async () => (db.failRead ? { data: null, error: { message: "boom" } } : { data: { form_config: structuredClone(db.row.form_config) }, error: null }),
        then: (res: (v: unknown) => unknown) => { // the conditional UPDATE: match and write in ONE step
          db.beforeUpdate?.();
          const hit = filters.every((f) => f(db.row));
          if (hit && patch) { Object.assign(db.row, structuredClone(patch)); db.writes++; }
          return Promise.resolve({ data: hit ? [structuredClone(db.row)] : [], error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));
const { PATCH } = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const send = (b: unknown) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
// A definition must follow the contract (real cue fields only, the essential ones present), so a test definition is the standard fields with the two labels under test.
const fields = (label = "Original", notes = "Notes") => DEFAULT_CONFIG.map((f) => (f.key === "name" ? { ...f, label } : f.key === "remarks" ? { ...f, label: notes } : { ...f }));
const cfg = (f = fields()) => ({ eventName: "Event", fields: f });
const STD = { custom: false };
beforeEach(() => { db.row = { id: "e1", name: "Event", form_config: null }; db.history.length = 0; db.writes = 0; db.failRead = false; db.beforeUpdate = null; });

describe("form_config compare-and-set (R1 F4)", () => {
  it("the first save from the standard fields works and returns the stored definition with a revision", async () => {
    const r = await send({ form_config: cfg(), expected_form: STD });
    expect(r.status).toBe(200);
    expect(r.event.form_config).toMatchObject({ definitionVersion: 1, definitionRevision: expect.any(String) });
    expect(db.history).toHaveLength(1);
  });
  it("two stale editors from the same revision: the first wins; the second is refused with 409 and nothing changes (no overwrite, no version, no history)", async () => {
    const first = await send({ form_config: cfg(), expected_form: STD });
    const rev = first.event.form_config.definitionRevision;
    const a = await send({ form_config: cfg(fields("Owner A title")), expected_form: { custom: true, revision: rev } });
    expect(a.status).toBe(200);
    const stored = JSON.stringify(db.row.form_config);
    const before = { writes: db.writes, history: db.history.length };
    const b = await send({ form_config: cfg(fields("Original", "Owner B notes")), expected_form: { custom: true, revision: rev } });
    expect(b).toMatchObject({ status: 409, code: "form_conflict" });
    expect(JSON.stringify(db.row.form_config)).toBe(stored);
    expect({ writes: db.writes, history: db.history.length }).toEqual(before);
    expect((db.row.form_config as { fields: { label: string }[] }).fields[0].label).toBe("Owner A title");
    expect((db.row.form_config as { definitionVersion: number }).definitionVersion).toBe(2);
  });
  it("reset is conditional too: a stale reset is refused; a current one works; a stale save from the standard baseline is refused once a definition exists", async () => {
    const first = await send({ form_config: cfg(), expected_form: STD });
    const rev = first.event.form_config.definitionRevision;
    expect(await send({ form_config: null, expected_form: { custom: true, revision: "old-revision" } })).toMatchObject({ status: 409, code: "form_conflict" });
    expect(db.row.form_config).not.toBeNull();
    expect(await send({ form_config: cfg(fields("Sneaky")), expected_form: STD })).toMatchObject({ status: 409 }); // someone else already saved; this tab still thinks "standard"
    expect((await send({ form_config: null, expected_form: { custom: true, revision: rev } })).status).toBe(200);
    expect(db.row.form_config).toBeNull();
    expect(await send({ form_config: null, expected_form: { custom: true, revision: rev } })).toMatchObject({ status: 409 }); // already standard: a "custom" baseline no longer matches
  });
  it("a definition saved before revisions existed is addressed with revision null, and gets a revision on its next save", async () => {
    db.row.form_config = { ...cfg(), definitionVersion: 4 };
    expect((await send({ form_config: cfg(fields("Renamed")), expected_form: { custom: true, revision: "made-up" } })).status).toBe(409);
    const ok = await send({ form_config: cfg(fields("Renamed")), expected_form: { custom: true, revision: null } });
    expect(ok.status).toBe(200);
    expect(ok.event.form_config).toMatchObject({ definitionVersion: 5, definitionRevision: expect.any(String) });
  });
  it("a request that does not say its baseline is refused before anything is read or written", async () => {
    for (const body of [{ form_config: cfg() }, { form_config: null }, { form_config: cfg(), expected_form: {} }, { form_config: cfg(), expected_form: { custom: true } }, { form_config: cfg(), expected_form: "x" }]) expect((await send(body)).status).toBe(400);
    expect(db.writes).toBe(0);
  });
  it("an unreadable current definition is a 503 that writes nothing", async () => {
    db.failRead = true;
    expect((await send({ form_config: cfg(), expected_form: STD })).status).toBe(503);
    expect(db.writes).toBe(0);
  });
  it("the baseline moving between the check and the write (the conditional UPDATE matches nothing) is a 409 and writes nothing", async () => {
    const first = await send({ form_config: cfg(), expected_form: STD });
    const rev = first.event.form_config.definitionRevision;
    db.beforeUpdate = () => { (db.row.form_config as Record<string, unknown>).definitionRevision = "other-writer"; db.beforeUpdate = null; }; // another writer lands after the read, before the UPDATE
    const writes = db.writes;
    const r = await send({ form_config: cfg(fields("Late")), expected_form: { custom: true, revision: rev } });
    expect(r).toMatchObject({ status: 409, code: "form_conflict" });
    expect(db.writes).toBe(writes);
    expect((db.row.form_config as { fields: { label: string }[] }).fields[0].label).toBe("Original");
  });
  it("other columns in the same request are not written when the form baseline is stale", async () => {
    const first = await send({ form_config: cfg(), expected_form: STD });
    void first;
    const r = await send({ name: "Renamed by stale tab", form_config: cfg(fields("X")), expected_form: STD });
    expect(r.status).toBe(409);
    expect(db.row.name).toBe("Event");
  });
});
