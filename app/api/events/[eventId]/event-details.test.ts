import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BASELINE_HEADER, encodeBaseline, type DetailsWire } from "@/lib/domain/event-details";
import { METADATA_BASELINE_HEADER, encodeMetadataBaseline } from "@/lib/domain/defaults-contract";
vi.mock("server-only", () => ({}));

// Settings 01 (Event Details): validation, owner-only access and the baseline compare-and-set for the detail fields. The database here is a MODEL of ONE conditional UPDATE (the filters are
// evaluated and the patch applied in a single synchronous step): it proves what the route asks the database to do and what it answers, NOT that a real Postgres serialises two writers.
// That is proved separately against the isolated Postgres (see the handoff).
type Row = { id: string; owner_id: string; name: string; event_date: string | null; venue: string | null; timezone: string | null; time_format: string; metadata: unknown; form_config: unknown };
const db = vi.hoisted(() => ({ row: null as null | Record<string, unknown>, role: "owner" as "owner" | "editor" | "viewer" | "none", writes: [] as Record<string, unknown>[], failRead: false }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, need: string) => {
    if (db.role === "none") return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    if (need === "owner" && db.role !== "owner") return NextResponse.json({ ok: false, error: "Only the owner can do that." }, { status: 403 });
    return { eventId: e, userId: "owner-a", role: db.role };
  },
}));
vi.mock("@/lib/server/object-history", () => ({ appendHistory: async () => "recorded" }));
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
        not: () => q,
        update: (p: Record<string, unknown>) => { patch = p; return q; },
        single: async () => {
          if (!db.row) return { data: null, error: { message: "none" } };
          if (patch) { Object.assign(db.row, structuredClone(patch)); db.writes.push(structuredClone(patch)); } // an unconditional update by id (metadata, form fields)
          return { data: structuredClone(db.row), error: null };
        },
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
const START: Row = { id: "e1", owner_id: "owner-a", name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix", time_format: "12h", metadata: null, form_config: null };
const base = (r: Partial<DetailsWire> = {}): DetailsWire => ({ name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix", time_format: "12h", ...r });
const send = (body: unknown, baseline: DetailsWire | null = base()) =>
  PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body), headers: baseline ? { [BASELINE_HEADER]: encodeBaseline(baseline) } : {} }), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { db.row = structuredClone(START); db.role = "owner"; db.writes = []; db.failRead = false; });

describe("Event Details: what a write may carry", () => {
  it("saves valid values and answers with the stored row (canonical: trimmed, empty venue = null)", async () => {
    const r = await send({ name: "  Autumn Gala  ", event_date: "2028-02-29", venue: "   ", timezone: "UTC", time_format: "24h" });
    expect(r.status).toBe(200);
    expect(r.event).toMatchObject({ id: "e1", name: "Autumn Gala", event_date: "2028-02-29", venue: null, timezone: "UTC", time_format: "24h" });
    expect(db.writes).toEqual([{ name: "Autumn Gala", event_date: "2028-02-29", venue: null, timezone: "UTC", time_format: "24h" }]);
  });
  it("explicit null clears the optional fields; an empty zone clears it; an omitted key is left alone", async () => {
    const r = await send({ event_date: null, venue: null, timezone: "" });
    expect(r.status).toBe(200);
    expect(db.writes).toEqual([{ event_date: null, venue: null, timezone: null }]);
    expect(db.row).toMatchObject({ name: "Spring Gala", time_format: "12h" });
  });
  it("accepts the limits exactly: a 120-character name (counted in characters, so emoji are one) and a 200-character venue", async () => {
    expect((await send({ name: "😀".repeat(120), venue: "v".repeat(200) })).status).toBe(200);
    expect(db.row!.name).toBe("😀".repeat(120));
  });
  it.each([
    ["a 121-character name is refused, never cut", { name: "X".repeat(121) }, "name"],
    ["a blank name is refused, not ignored", { name: "   " }, "name"],
    ["a name that is not text", { name: 42 }, "name"],
    ["a 201-character venue is refused, never cut", { venue: "v".repeat(201) }, "venue"],
    ["a venue that is not text", { venue: 5 }, "venue"],
    ["a date that is not a real day (not a leap year)", { event_date: "2027-02-29" }, "event_date"],
    ["a date in the wrong shape", { event_date: "20/11/2026" }, "event_date"],
    ["an empty date string (clear with null)", { event_date: "" }, "event_date"],
    ["a made-up zone", { timezone: "Mars/Olympus" }, "timezone"],
    ["a zone that is not text", { timezone: 5 }, "timezone"],
    ["an unknown clock format", { time_format: "25h" }, "time_format"],
  ])("%s: 400 naming the field, nothing written", async (_n, body, field) => {
    const r = await send(body);
    expect(r.status).toBe(400);
    expect(Object.keys(r.errors)).toContain(field);
    expect(db.writes).toEqual([]);
    expect(db.row).toEqual(START);
  });
  it("a body that is not an object is refused before anything happens", async () => {
    for (const b of [null, [], "x", 3]) expect((await send(b)).status).toBe(400);
    expect(db.writes).toEqual([]);
  });
  it("accepts UTC and America/Phoenix", async () => {
    expect((await send({ timezone: "UTC" })).status).toBe(200);
    expect((await send({ timezone: "America/Phoenix" }, base({ timezone: "UTC" }))).status).toBe(200);
  });
});

describe("Event Details: baseline compare-and-set", () => {
  it("a write that does not say what it was made from is refused and writes nothing", async () => {
    const r = await send({ name: "Sneaky" }, null);
    expect(r).toMatchObject({ status: 400, code: "baseline_required" });
    expect(db.writes).toEqual([]);
  });
  it("a garbled baseline is the same as none", async () => {
    const r = await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ name: "x" }), headers: { [BASELINE_HEADER]: "%%%not-base64" } }), P);
    expect(r.status).toBe(400);
    expect(db.writes).toEqual([]);
  });
  it("two owners from the same baseline: the first wins, the second gets 409 with the current values and changes nothing, so a stale name form cannot restore an old venue", async () => {
    const a = await send({ name: "Owner A name", event_date: "2026-11-20", venue: "Owner A hall", timezone: "America/Phoenix" });
    expect(a.status).toBe(200);
    const b = await send({ name: "Owner B name", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix" }); // B never touched the venue: still the old one
    expect(b.status).toBe(409);
    expect(b.code).toBe("details_conflict");
    expect(b.current).toMatchObject({ name: "Owner A name", venue: "Owner A hall" });
    expect(db.row).toMatchObject({ name: "Owner A name", venue: "Owner A hall" });
    expect(db.writes).toHaveLength(1);
  });
  it("after reviewing the current values a second owner can save from THAT baseline", async () => {
    await send({ name: "Owner A name" });
    const b = await send({ name: "Owner B name" }, base({ name: "Owner A name" }));
    expect(b.status).toBe(200);
    expect(db.row!.name).toBe("Owner B name");
  });
  it("a change to ANY field since the baseline is a conflict (date, venue, zone)", async () => {
    for (const moved of [{ event_date: "2026-12-01" }, { venue: null }, { timezone: "UTC" }]) {
      db.row = { ...structuredClone(START), ...moved };
      const r = await send({ name: "Mine" });
      expect(r.status).toBe(409);
      expect(db.row!.name).toBe("Spring Gala");
    }
  });
  it("a deleted event is 404, not a conflict", async () => {
    db.row = null;
    expect((await send({ name: "Mine" })).status).toBe(404);
  });
  it("if the current values cannot be read after a miss, nothing is claimed: 503, nothing written", async () => {
    db.row = { ...structuredClone(START), name: "Moved" };
    db.failRead = true;
    expect((await send({ name: "Mine" })).status).toBe(503);
    expect(db.writes).toEqual([]);
  });
  it("optional details (metadata) keep their own contract: no DETAILS baseline needed (they carry their own metadata baseline, see metadata-cas.test.ts)", async () => {
    const r = await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ metadata: { clientRef: "ACME" } }), headers: { [METADATA_BASELINE_HEADER]: encodeMetadataBaseline(null) } }), P);
    expect(r.status).toBe(200);
    expect(db.writes).toEqual([{ metadata: { clientRef: "ACME" } }]);
  });
});

describe("Event Details: who may write (owner only, enforced on the server)", () => {
  it.each(["editor", "viewer", "none"] as const)("%s cannot write the details, even with a perfect baseline: nothing changes", async (role) => {
    db.role = role;
    const r = await send({ name: "Hijacked", venue: "Elsewhere" });
    expect([403, 404]).toContain(r.status);
    expect(db.writes).toEqual([]);
    expect(db.row).toEqual(START);
  });
});
