import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// The execution-log routes over an in-memory MODEL of run_events / programs / live_state / runs. Not a database: the append-only
// trigger and the unique index are modelled only as far as "update is never called" and "the same fact id is refused".
type Row = Record<string, unknown>;
let role: "viewer" | "editor" | "owner";
let grants: { role: string; scope: { kind: string; id: string } }[];
let tableOn: boolean;
let events: Row[];
let liveShow: string | null;
let runRow: Row | null;
const writes: string[] = [];
const CUE = "11111111-1111-4111-8111-111111111111";
const ARR = "22222222-2222-4222-8222-222222222222";
const DEP = "33333333-3333-4333-8333-333333333333";
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string) => (role === ("none" as never) ? NextResponse.json({ ok: false }, { status: 404 }) : { userId: "u1", eventId: e, role }),
}));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => grants }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      const f: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => ((f[k] = v), q);
      q.order = () => q;
      q.limit = () => q;
      q.update = () => (writes.push(`update:${t}`), q);
      q.insert = (rows: Row | Row[]) => {
        writes.push(`insert:${t}`);
        const list = Array.isArray(rows) ? rows : [rows];
        if (t !== "run_events") return Promise.resolve({ error: null });
        if (!tableOn) return Promise.resolve({ error: { code: "42P01", message: "relation run_events does not exist" } });
        for (const r of list) {
          if (r.command_id && events.some((e) => e.command_id === r.command_id && e.kind === r.kind && (e.program_id ?? null) === (r.program_id ?? null))) return Promise.resolve({ error: { code: "23505", message: "duplicate" } });
          events.push({ ...r, id: `00000000-0000-4000-8000-${String(events.length + 1).padStart(12, "0")}`, seq: events.length + 1, occurred_at: "2026-10-26T10:00:00.000Z" });
        }
        return Promise.resolve({ error: null });
      };
      q.single = async () => (t === "live_state" ? { data: { active_session_id: liveShow }, error: null } : { data: null, error: null });
      q.maybeSingle = async () => {
        if (t === "programs") return { data: f.id === CUE ? { id: CUE, name: "Keynote", session_id: "s1" } : null, error: null };
        if (t === "runs") return runRow ? { data: runRow, error: null } : { data: null, error: null };
        if (t === "run_events") return { data: events.find((e) => e.id === f.id) ?? null, error: tableOn ? null : { code: "42P01" } };
        return { data: null, error: null };
      };
      q.then = (res: (v: unknown) => void) => res(t === "run_events" ? (tableOn ? { data: events.filter((e) => Object.entries(f).every(([k, v]) => e[k] === v)), error: null } : { data: null, error: { code: "42P01", message: "relation run_events does not exist" } }) : { data: [], error: null });
      return q;
    },
  }),
}));
const logRoute = await import("./route");
const factsRoute = await import("./facts/route");
const corrRoute = await import("./corrections/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const post = (h: (r: Request, c: typeof P) => Promise<Response>, body: unknown) => h(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), P);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const RUN = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  role = "owner";
  grants = [];
  tableOn = true;
  liveShow = "s1";
  runRow = { id: RUN, event_id: "e1", show_id: "s1", kind: "live", state: "running", basis_kind: "issue", basis_issue_id: "55555555-5555-4555-8555-555555555555", basis_version_number: 3, basis_hash: "a".repeat(64), basis_snapshot: { schema: 1, sessions: [] }, started_at: null, ended_at: null, started_by_user_id: null };
  events = [
    { id: ARR, seq: 1, kind: "arrival", run_id: RUN, event_id: "e1", occurrence_id: "o1", program_id: CUE, cue_name: "Keynote", occurred_at: "2026-10-26T10:00:00.000Z", detail: { repeat: false } },
    { id: DEP, seq: 2, kind: "departure", run_id: RUN, event_id: "e1", occurrence_id: "o1", program_id: CUE, cue_name: "Keynote", occurred_at: "2026-10-26T10:05:00.000Z" },
  ];
  writes.length = 0;
});

describe("GET run-log", () => {
  it("returns the log and the effective occurrences; read-only", async () => {
    const r = await j(await logRoute.GET(new Request("http://x?current=1"), P));
    expect(r).toMatchObject({ status: 200, enabled: true, runId: RUN });
    expect(r.events).toHaveLength(2);
    expect(r.occurrences[0]).toMatchObject({ occurrenceId: "o1", corrected: false });
    expect(writes).toEqual([]);
  });
  it("without the migration it says there is NO log here (enabled:false), not an empty one", async () => {
    tableOn = false;
    expect(await j(await logRoute.GET(new Request("http://x"), P))).toMatchObject({ status: 200, enabled: false });
  });
  it("a viewer may read; a non-member may not; a bad run id is a 400", async () => {
    role = "viewer";
    expect((await j(await logRoute.GET(new Request("http://x"), P))).status).toBe(200);
    expect((await j(await logRoute.GET(new Request("http://x?runId=nope"), P))).status).toBe(400);
    role = "none" as never;
    expect((await j(await logRoute.GET(new Request("http://x"), P))).status).toBe(404);
  });
});

describe("standby / response facts (KF-140)", () => {
  it("a response needs a department; a standby is recorded against the live run and its issued version; it moves nothing", async () => {
    expect((await j(await post(factsRoute.POST, { kind: "response", programId: CUE }))).code).toBe("department_required");
    const r = await j(await post(factsRoute.POST, { kind: "standby", programId: CUE, department: "Audio" }));
    expect(r).toMatchObject({ status: 200, recorded: true, duplicate: false });
    expect(events.at(-1)).toMatchObject({ kind: "standby", run_id: RUN, issue_version: 3, department: "Audio", program_id: CUE });
    expect(writes.filter((w) => w.startsWith("update"))).toEqual([]); // nothing about the show was touched
  });
  it("'observed' cannot be typed by a person: no integration is connected", async () => {
    expect(await j(await post(factsRoute.POST, { kind: "observed", programId: CUE, department: "Audio" }))).toMatchObject({ status: 501, code: "no_integration" });
    expect(events).toHaveLength(2);
  });
  it("a double tap with the same fact id is recorded once", async () => {
    const body = { kind: "response", programId: CUE, department: "Lights", factId: "66666666-6666-4666-8666-666666666666" };
    expect((await j(await post(factsRoute.POST, body))).duplicate).toBe(false);
    expect((await j(await post(factsRoute.POST, body))).duplicate).toBe(true);
    expect(events.filter((e) => e.kind === "response")).toHaveLength(1);
  });
  it("a cue of another event is a 404; no log table is a 501; a viewer is refused", async () => {
    expect((await j(await post(factsRoute.POST, { kind: "standby", programId: "77777777-7777-4777-8777-777777777777" }))).status).toBe(404);
    tableOn = false;
    expect((await j(await post(factsRoute.POST, { kind: "standby", programId: CUE }))).status).toBe(501);
    tableOn = true;
    role = "viewer";
    expect((await j(await post(factsRoute.POST, { kind: "standby", programId: CUE }))).status).toBe(403);
  });
});

describe("corrections (KF-143)", () => {
  const ok = { correctsEventId: DEP, type: "log-correction", field: "actualEnd", value: "2026-10-26T10:04:00.000Z", reason: "Wrong time captured" };
  it("a log correction is a NEW record pointing at the original; the original is untouched; live state is never touched", async () => {
    const r = await j(await post(corrRoute.POST, ok));
    expect(r).toMatchObject({ status: 200, recorded: true });
    expect(r.note).toMatch(/not moved, nothing was re-run and no device was triggered/);
    expect(events.at(-1)).toMatchObject({ kind: "correction", corrects_event_id: DEP, occurrence_id: "o1", reason: "Wrong time captured", detail: { type: "log-correction", field: "actualEnd", value: "2026-10-26T10:04:00.000Z" } });
    expect(events[1].occurred_at).toBe("2026-10-26T10:05:00.000Z");
    expect(writes).toEqual(["insert:run_events"]); // no update, nothing on live_state
  });
  it("a replay or navigation is not a correction", async () => {
    for (const type of ["replay", "navigation"]) expect(await j(await post(corrRoute.POST, { ...ok, type }))).toMatchObject({ status: 400, code: "not_a_correction" });
  });
  it("a compensating action records what a person did and cannot change a time", async () => {
    expect((await j(await post(corrRoute.POST, { ...ok, type: "compensating-action" }))).status).toBe(400);
    const r = await j(await post(corrRoute.POST, { correctsEventId: ARR, type: "compensating-action", field: "note", value: "Fired the cue by hand", reason: "Cue did not fire" }));
    expect(r.status).toBe(200);
  });
  it("needs a reason; refuses a future time, the wrong field for the record, a missing record and a correction of a correction", async () => {
    expect((await j(await post(corrRoute.POST, { ...ok, reason: "x" }))).code).toBe("reason_required");
    expect((await j(await post(corrRoute.POST, { ...ok, value: "2999-01-01T00:00:00Z" }))).status).toBe(400);
    expect((await j(await post(corrRoute.POST, { ...ok, field: "actualStart" }))).status).toBe(400); // DEP is a departure
    expect((await j(await post(corrRoute.POST, { ...ok, correctsEventId: "88888888-8888-4888-8888-888888888888" }))).status).toBe(404);
    await post(corrRoute.POST, ok);
    const corrId = events.at(-1)!.id as string;
    expect((await j(await post(corrRoute.POST, { ...ok, correctsEventId: corrId }))).code).toBe("correct_the_original");
  });
  it("only someone who may operate the show can correct the record", async () => {
    role = "editor";
    expect((await j(await post(corrRoute.POST, ok))).status).toBe(403);
    role = "owner";
    grants = [{ role: "caller", scope: { kind: "event", id: "e1" } }];
    role = "viewer";
    expect((await j(await post(corrRoute.POST, ok))).status).toBe(403); // a caller calls the show but does not correct its record
  });
});
