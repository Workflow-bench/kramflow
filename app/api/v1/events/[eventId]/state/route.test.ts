import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// Settings 07 E04/E05: the read-only state route over a scripted query builder that RECORDS every table, column list and predicate, so the test fails if a column does not exist, an event predicate is missing, a child
// read error is swallowed, or a private field leaks. (Positive twins of the audit's counterexamples. The real hosted column names are name and duration.) A scripted client is not Postgres.
vi.mock("server-only", () => ({}));
const requireIntegrationCredential = vi.fn();
vi.mock("@/lib/server/integration-credentials", () => ({ requireIntegrationCredential, NO_STORE: { "Cache-Control": "no-store" } }));
const REAL_PROGRAM_COLUMNS = new Set(["id", "sort_order", "session_id", "event_id", "type", "name", "duration", "status", "presenter", "remarks"]);
const REAL_LIVE_COLUMNS = new Set(["event_id", "active_session_id", "paused_at", "progress_by_session", "version", "updated_at", "controller_id", "controller_claimed_at", "notes_overrides", "presenter_state", "item_actuals", "alert"]);
type Q = { table: string; columns: string; filters: [string, unknown][] };
const queries: Q[] = [];
let live: Record<string, unknown> | null; let liveVersions: number[]; let liveError: boolean; let sessionError: boolean; let programsError: boolean; let programs: Record<string, unknown>[]; let session: unknown;
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const q: Q = { table, columns: "", filters: [] }; queries.push(q);
      const b: Record<string, unknown> = {};
      b.select = (c: string) => ((q.columns = c), b);
      b.eq = (k: string, v: unknown) => (q.filters.push([k, v]), b);
      b.gte = (k: string, v: unknown) => (q.filters.push([`>=${k}`, v]), b);
      b.order = () => b; b.limit = () => b;
      const result = () => {
        if (table === "live_state") { if (liveError) return { data: null, error: { code: "XX000" } }; const row = live && { ...live, version: liveVersions.length > 1 ? liveVersions.shift() : liveVersions[0] }; return { data: row, error: null }; }
        if (table === "sessions") return sessionError ? { data: null, error: { code: "XX000" } } : { data: session, error: null };
        if (table === "programs") { for (const c of q.columns.split(",").map((x) => x.trim())) if (!REAL_PROGRAM_COLUMNS.has(c)) return { data: null, error: { code: "42703", message: `column ${c} does not exist` } }; return programsError ? { data: null, error: { code: "XX000" } } : { data: programs, error: null }; }
        return { data: null, error: null };
      };
      for (const c of q.columns.split(",")) void c;
      b.maybeSingle = async () => { for (const c of q.columns.split(",").map((x) => x.trim()).filter(Boolean)) if (table === "live_state" && !REAL_LIVE_COLUMNS.has(c)) return { data: null, error: { code: "42703" } }; return result(); };
      b.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);
      return b;
    },
  }),
}));
const { GET } = await import("./route");
const get = () => GET(new Request("http://x/api/v1/events/e1/state", { headers: { authorization: "Bearer kf_live_synthetic" } }), { params: Promise.resolve({ eventId: "e1" }) });
beforeEach(() => {
  queries.length = 0; requireIntegrationCredential.mockReset(); requireIntegrationCredential.mockResolvedValue({ id: "c1", eventId: "e1", label: "x", rateHeaders: { "RateLimit-Limit": "120", "RateLimit-Remaining": "119" } });
  live = { event_id: "e1", active_session_id: "s1", paused_at: null, progress_by_session: { s1: { currentOrder: 1, startedAt: "2026-11-18T11:55:00Z" } }, version: 4, updated_at: "2026-11-18T11:59:00Z", controller_id: "operator-tab-id", controller_claimed_at: "2020-01-01T00:00:00Z", notes_overrides: { a: "INTERNAL CUE NOTE" }, internal_future_column: "NOT FOR EXTERNAL OUTPUT" };
  liveVersions = [4]; liveError = false; sessionError = false; programsError = false; session = { id: "s1", day_label: "Day1", session_label: "Main" };
  programs = [{ id: "p1", sort_order: 1, type: "item", name: "Opening", duration: 5, status: "confirmed" }, { id: "p2", sort_order: 2, type: "item", name: "Keynote", duration: 30, status: "confirmed" }];
});

describe("GET /api/v1/events/[eventId]/state", () => {
  it("returns the current and next cue read from the REAL columns, with minutes converted to seconds (positive twin of the empty-success counterexample)", async () => {
    const res = await get(); const j = await res.json();
    expect(res.status).toBe(200);
    expect(j.currentCue).toMatchObject({ name: "Opening", durationSeconds: 300 });
    expect(j.nextCue).toMatchObject({ name: "Keynote", durationSeconds: 1800 });
    const p = queries.find((q) => q.table === "programs")!;
    expect(p.columns).toBe("id, sort_order, type, name, duration, status");
    expect(p.columns).not.toMatch(/title|duration_seconds/);
  });
  it("every read is scoped to the event, including the session and the cues", async () => {
    await get();
    for (const q of queries) expect(q.filters, q.table).toContainEqual(q.table === "live_state" || q.table === "sessions" || q.table === "programs" ? ["event_id", "e1"] : expect.anything());
    expect(queries.find((q) => q.table === "programs")!.filters).toContainEqual(["session_id", "s1"]);
  });
  it("does not leak notes, controller ids or future columns, and an ancient controller claim is NOT active (positive twins)", async () => {
    const j = await (await get()).json(); const text = JSON.stringify(j);
    expect(text).not.toMatch(/INTERNAL CUE NOTE|NOT FOR EXTERNAL OUTPUT|operator-tab-id|notes_overrides|liveState/);
    expect(j.controller).toEqual({ occupied: false, staleAfterSeconds: 45 });
    expect(queries.find((q) => q.table === "live_state")!.columns).not.toBe("*");
  });
  it("a failed child read is a 503 naming the part, never an ok:true with empty cues", async () => {
    programsError = true; let res = await get(); let j = await res.json();
    expect(res.status).toBe(503); expect(j).toMatchObject({ ok: false, code: "state_unavailable", part: "cues" }); expect(j.currentCue).toBeUndefined();
    programsError = false; sessionError = true; res = await get(); j = await res.json();
    expect(res.status).toBe(503); expect(j.part).toBe("session");
    sessionError = false; liveError = true; res = await get(); expect((await res.json()).part).toBe("live_state");
  });
  it("a missing live state is 404 live_state_missing, distinct from a database failure", async () => {
    live = null; const res = await get(); expect(res.status).toBe(404); expect((await res.json()).code).toBe("live_state_missing");
  });
  it("sends no-store plus the rate headers, and says when the version moved while reading", async () => {
    liveVersions = [4, 5]; const res = await get();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    expect((await res.json()).basis.changedDuringRead).toBe(true);
  });
  it("authenticates first: a refused key reaches no table", async () => {
    requireIntegrationCredential.mockResolvedValue(NextResponse.json({ ok: false }, { status: 401 }));
    expect((await get()).status).toBe(401);
    expect(queries).toHaveLength(0);
  });
  it("only reads: no insert, update, delete or rpc is ever issued by this route", async () => {
    await get();
    expect(queries.every((q) => ["live_state", "sessions", "programs"].includes(q.table))).toBe(true);
  });
});
