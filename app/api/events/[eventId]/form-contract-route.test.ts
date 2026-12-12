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
const std = () => JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as Record<string, unknown>[];
const withKey = (key: string, patch: Record<string, unknown>) => std().map((f) => (f.key === key ? { ...f, ...patch } : f));
const cfg = (fields: unknown) => ({ eventName: "Event", fields });
const STD = { custom: false };
beforeEach(() => { db.row = { id: "e1", name: "Event", form_config: null }; db.history.length = 0; db.writes = 0; db.failRead = false; db.beforeUpdate = null; });

describe("Settings 05 (F05): the server holds a definition to the contract", () => {
  it("a made-up field is refused with a reason and nothing is written", async () => {
    const r = await send({ form_config: cfg([...std(), { key: "unpersistedField", label: "Invisible data", type: "text", required: true, group: "Basics" }]), expected_form: STD });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.errors)).toMatch(/not a cue field/);
    expect(db.writes).toBe(0);
    expect(db.row.form_config).toBeNull();
  });
  it("missing essential fields, a blank or overlong label, a changed type, an unsupported rule or an unknown setting are each refused", async () => {
    for (const fields of [std().filter((f) => f.key !== "name"), withKey("description", { label: "  " }), withKey("description", { label: "x".repeat(61) }), withKey("description", { type: "checkbox" }), withKey("cameraAngle", { visibleIf: { field: "nothing", equals: "x" } }), withKey("description", { extra: 1 }), withKey("status", { options: [{ value: "confirmed", label: "Yes" }] })]) {
      expect((await send({ form_config: cfg(fields), expected_form: STD })).status).toBe(400);
    }
    expect(db.writes).toBe(0);
  });
  it("a valid definition is stored with trimmed labels, a server version and revision", async () => {
    const r = await send({ form_config: cfg(withKey("name", { label: "  Show cue  " })), expected_form: STD });
    expect(r.status).toBe(200);
    expect(r.event.form_config.fields.find((f: { key: string }) => f.key === "name").label).toBe("Show cue");
    expect(r.event.form_config).toMatchObject({ definitionVersion: 1 });
  });
  it("a legacy plain choice list on a reference key is kept unchanged only when it was already stored that way", async () => {
    const legacy = withKey("partitionId", { type: "select", referenceTo: undefined, options: [{ value: "x", label: "X" }] });
    expect((await send({ form_config: cfg(legacy), expected_form: STD })).status).toBe(400);
    db.row.form_config = { eventName: "Event", fields: legacy, definitionVersion: 1, definitionRevision: "r1" };
    const ok = await send({ form_config: cfg(legacy.map((f) => (f.key === "name" ? { ...f, label: "Renamed" } : f))), expected_form: { custom: true, revision: "r1" } });
    expect(ok.status).toBe(200);
    expect(ok.event.form_config.fields.find((f: { key: string }) => f.key === "partitionId").type).toBe("select");
  });
  it("a reset records one history line and the next custom save starts again at version 1", async () => {
    const a = await send({ form_config: cfg(withKey("name", { label: "A" })), expected_form: STD });
    const b = await send({ form_config: cfg(withKey("name", { label: "B" })), expected_form: { custom: true, revision: a.event.form_config.definitionRevision } });
    expect(b.event.form_config.definitionVersion).toBe(2);
    const before = db.history.length;
    const r = await send({ form_config: null, expected_form: { custom: true, revision: b.event.form_config.definitionRevision } });
    expect(r.event.form_config).toBeNull();
    expect(db.history.length).toBe(before + 1);
    expect(JSON.stringify(db.history.at(-1))).toMatch(/reset to the standard fields/);
    const c = await send({ form_config: cfg(withKey("name", { label: "C" })), expected_form: STD });
    expect(c.event.form_config.definitionVersion).toBe(1);
  });
  it("resetting when already standard records nothing", async () => {
    const r = await send({ form_config: null, expected_form: STD });
    expect(r.status).toBe(200);
    expect(db.history).toHaveLength(0);
  });
});
