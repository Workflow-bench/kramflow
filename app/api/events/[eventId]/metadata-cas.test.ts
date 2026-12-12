import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { METADATA_BASELINE_HEADER, encodeMetadataBaseline, sameMetadataValue } from "@/lib/domain/defaults-contract";
import { BASELINE_HEADER, encodeBaseline } from "@/lib/domain/event-details";
vi.mock("server-only", () => ({}));

// Settings 02: the optional event details (metadata) are replaced as one object, so the write is ONE conditional UPDATE on the object it was made from. The database here is a MODEL of that single
// statement (filters evaluated and the patch applied in one synchronous step); it proves what the route asks the database to do and what it answers. The real Postgres race is run on the isolated stack.
const db = vi.hoisted(() => ({ row: null as null | Record<string, unknown>, role: "owner" as "owner" | "editor" | "viewer" | "none", writes: [] as Record<string, unknown>[], history: [] as unknown[], failRead: false }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, need: string) => {
    if (db.role === "none") return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    if (need === "owner" && db.role !== "owner") return NextResponse.json({ ok: false, error: "Only the owner can do that." }, { status: 403 });
    return { eventId: e, userId: "owner-a", role: db.role };
  },
}));
vi.mock("@/lib/server/object-history", () => ({ appendHistory: async (_d: unknown, e: unknown) => { db.history.push(e); return "recorded"; } }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Owner A" }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let patch: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        is: (c: string, v: null) => { filters.push((r) => (r[c] ?? null) === v); return q; },
        filter: (c: string, op: string, v: string) => { filters.push((r) => op === "eq" && sameMetadataValue(r[c], JSON.parse(v))); return q; },
        not: () => q,
        update: (p: Record<string, unknown>) => { patch = p; return q; },
        single: async () => { if (!db.row) return { data: null, error: { message: "none" } }; if (patch) { Object.assign(db.row, structuredClone(patch)); db.writes.push(structuredClone(patch)); } return { data: structuredClone(db.row), error: null }; },
        maybeSingle: async () => (db.failRead ? { data: null, error: { message: "boom" } } : { data: db.row ? structuredClone(db.row) : null, error: null }),
        then: (res: (v: unknown) => unknown) => {
          const hit = !!db.row && filters.every((f) => f(db.row!));
          if (hit && patch) { Object.assign(db.row!, structuredClone(patch)); db.writes.push(structuredClone(patch)); }
          return Promise.resolve({ data: hit ? [structuredClone(db.row)] : [], error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));
const { PATCH } = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const START = { id: "e1", owner_id: "owner-a", name: "Gala", event_date: null, venue: null, timezone: null, time_format: "12h", metadata: { clientRef: "OLD", labels: ["a"] }, form_config: null };
const send = (body: unknown, meta: Record<string, unknown> | null | undefined, extra: Record<string, string> = {}) =>
  PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body), headers: { ...(meta === undefined ? {} : { [METADATA_BASELINE_HEADER]: encodeMetadataBaseline(meta) }), ...extra } }), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { db.row = structuredClone(START); db.role = "owner"; db.writes = []; db.history = []; db.failRead = false; });

describe("optional details: baseline compare-and-set", () => {
  it("a save from the current baseline works, answers the stored row and records one history entry", async () => {
    const r = await send({ metadata: { clientRef: "NEW", labels: ["a", "b"] } }, { clientRef: "OLD", labels: ["a"] });
    expect(r.status).toBe(200);
    expect(r.event.metadata).toEqual({ clientRef: "NEW", labels: ["a", "b"] });
    expect(db.writes).toHaveLength(1);
    expect(db.history).toHaveLength(1);
  });
  it("key order in the baseline does not matter (it is an object, not text)", async () => {
    expect((await send({ metadata: { clientRef: "X" } }, { labels: ["a"], clientRef: "OLD" })).status).toBe(200);
  });
  it("a write that does not say what it was made from is refused before anything is written", async () => {
    const r = await send({ metadata: { clientRef: "X" } }, undefined);
    expect(r).toMatchObject({ status: 400, code: "baseline_required" });
    expect(db.writes).toEqual([]);
    expect(db.history).toEqual([]);
  });
  it("a garbled baseline is the same as none", async () => {
    expect((await send({ metadata: { clientRef: "X" } }, undefined, { [METADATA_BASELINE_HEADER]: "%%%" })).status).toBe(400);
    expect(db.writes).toEqual([]);
  });
  it("two stale editors: the first wins; the second gets 409 metadata_conflict with the stored object; no write, no history, nothing changed", async () => {
    const a = await send({ metadata: { clientRef: "A" } }, { clientRef: "OLD", labels: ["a"] });
    expect(a.status).toBe(200);
    const before = { writes: db.writes.length, history: db.history.length, row: JSON.stringify(db.row) };
    const b = await send({ metadata: { clientRef: "B", labels: ["a"] } }, { clientRef: "OLD", labels: ["a"] });
    expect(b).toMatchObject({ status: 409, code: "metadata_conflict", currentMetadata: { clientRef: "A" } });
    expect({ writes: db.writes.length, history: db.history.length, row: JSON.stringify(db.row) }).toEqual(before);
  });
  it("a null baseline matches only a null column", async () => {
    db.row!.metadata = null;
    expect((await send({ metadata: { clientRef: "first" } }, null)).status).toBe(200);
    expect((await send({ metadata: { clientRef: "again" } }, null)).status).toBe(409);
  });
  it("invalid details are refused with the fields named, before the baseline is looked at", async () => {
    const r = await send({ metadata: { brandColor: "red" } }, { clientRef: "OLD", labels: ["a"] });
    expect(r.status).toBe(400);
    expect(r.errors.brandColor).toBeTruthy();
    expect(db.writes).toEqual([]);
  });
  it("a missing event is 404; an unreadable current state after a miss is 503 and writes nothing", async () => {
    db.row = null;
    expect((await send({ metadata: { clientRef: "X" } }, { a: "b" })).status).toBe(404);
    db.row = { ...structuredClone(START) };
    db.failRead = true;
    expect((await send({ metadata: { clientRef: "X" } }, { clientRef: "stale" })).status).toBe(503);
    expect(db.writes).toEqual([]);
  });
  it("owner only, on the server: editor, viewer and outsider cannot write, even with the right baseline", async () => {
    for (const role of ["editor", "viewer", "none"] as const) {
      db.role = role;
      const r = await send({ metadata: { clientRef: "Hijack" } }, { clientRef: "OLD", labels: ["a"] });
      expect([403, 404]).toContain(r.status);
    }
    expect(db.writes).toEqual([]);
    expect(db.row).toEqual(START);
  });
  it("Event Details and optional details do not interfere: a details write needs no metadata baseline and leaves metadata alone; a combined write needs both", async () => {
    const d = await send({ name: "Gala 2", event_date: null, venue: null, timezone: null }, undefined, { [BASELINE_HEADER]: encodeBaseline({ name: "Gala", event_date: null, venue: null, timezone: null, time_format: "12h" }) });
    expect(d.status).toBe(200);
    expect(db.row!.metadata).toEqual(START.metadata);
    const both = await send({ name: "Gala 3", metadata: { clientRef: "Z" } }, { clientRef: "OLD", labels: ["a"] }, { [BASELINE_HEADER]: encodeBaseline({ name: "Gala 2", event_date: null, venue: null, timezone: null, time_format: "12h" }) });
    expect(both.status).toBe(200);
    const stale = await send({ name: "Gala 4", metadata: { clientRef: "Y" } }, { clientRef: "OLD", labels: ["a"] }, { [BASELINE_HEADER]: encodeBaseline({ name: "Gala 3", event_date: null, venue: null, timezone: null, time_format: "12h" }) });
    expect(stale).toMatchObject({ status: 409, code: "metadata_conflict" });
    expect(db.row!.name).toBe("Gala 3");
  });
  it("the form-field compare-and-set is untouched: a form change without expected_form is still refused", async () => {
    expect((await send({ form_config: null }, undefined)).status).toBe(400);
  });
});
