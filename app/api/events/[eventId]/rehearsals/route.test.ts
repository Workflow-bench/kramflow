import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// A rehearsal is its own run and its own record. The model below THROWS if live_state is touched and records every write, so the
// isolation claim is checked, not assumed. A model of the tables, not a database.
type Row = Record<string, unknown>;
let role: "viewer" | "editor" | "owner";
let runsOn: boolean;
let eventsOn: boolean;
let runs: Row[];
let events: Row[];
const touched: string[] = [];
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const RUN = "99999999-9999-4999-8999-999999999999";
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => [] }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
vi.mock("@/lib/data/sessions", () => ({
  fetchSessions: async () => [
    { id: "s1", sheetName: "s", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [C1, C2].map((id, i) => ({ id, order: i + 1, type: "item", title: `Cue ${i + 1}`, durationMinutes: 5, status: "confirmed", audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null } })) },
  ],
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      touched.push(t);
      if (t === "live_state") throw new Error("a rehearsal must never touch live_state");
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      q.insert = (rows: Row | Row[]) => {
        const list = Array.isArray(rows) ? rows : [rows];
        if (t === "runs") {
          if (!runsOn) return Promise.resolve({ error: { code: "42P01", message: "relation runs does not exist" } });
          if (runs.some((r) => r.id === list[0].id)) return Promise.resolve({ error: { code: "23505" } });
          runs.push({ ...list[0] });
          return Promise.resolve({ error: null });
        }
        if (t === "run_events") {
          if (!eventsOn) return Promise.resolve({ error: { code: "42P01" } });
          events.push(...list);
          return Promise.resolve({ error: null });
        }
        return Promise.resolve({ error: null });
      };
      q.then = (res: (v: unknown) => void) => res(t === "runs" ? { data: runsOn ? runs.filter((r) => r.kind === "rehearsal") : null, error: runsOn ? null : { code: "42P01" } } : t === "run_events" ? { data: events.filter((e) => e.action === "rehearsal.name"), error: null } : { data: [], error: null });
      return q;
    },
  }),
}));
const { GET, POST } = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const post = (b: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const good = { runId: RUN, showId: "s1", name: "Dress rehearsal 1", notes: "Mic 2 crackled", passes: [{ programId: C1, startedAt: "2026-10-26T10:00:00Z", endedAt: "2026-10-26T10:06:00Z" }, { programId: C2, startedAt: "2026-10-26T10:06:00Z", endedAt: null }] };

beforeEach(() => {
  role = "owner";
  runsOn = true;
  eventsOn = true;
  runs = [];
  events = [];
  touched.length = 0;
});

describe("rehearsal runs (KF-149)", () => {
  it("saves a NAMED rehearsal run with its own actuals and notes, pinned to the plan it rehearsed, and never touches live_state", async () => {
    const r = await j(await post(good));
    expect(r).toMatchObject({ status: 201, created: true, eventsRecorded: true });
    expect(runs[0]).toMatchObject({ id: RUN, kind: "rehearsal", state: "ended", show_id: "s1", basis_kind: "draft" });
    expect(events.map((e) => [e.kind, e.action])).toEqual([["note", "rehearsal.name"], ["note", "rehearsal.notes"], ["arrival", "rehearsal"], ["departure", "rehearsal"], ["arrival", "rehearsal"]]);
    expect(events.every((e) => e.run_id === RUN)).toBe(true);
    expect(events.find((e) => e.action === "rehearsal.name")!.note).toBe("Dress rehearsal 1");
    const arrival = events.find((e) => e.kind === "arrival")!;
    expect(events.find((e) => e.kind === "departure")!.occurrence_id).toBe(arrival.occurrence_id);
    expect(touched).not.toContain("live_state");
  });
  it("saving the same rehearsal twice (a retry after a lost answer) creates ONE run: the client-chosen id is the identity", async () => {
    await post(good);
    const again = await j(await post(good));
    expect(again).toMatchObject({ status: 200, created: false });
    expect(runs).toHaveLength(1);
    expect(events.filter((e) => e.action === "rehearsal.name")).toHaveLength(1);
  });
  it("needs a name, a client run id and valid passes; a cue that is not in the show is dropped, not invented into it", async () => {
    expect((await j(await post({ ...good, name: "x" }))).code).toBe("name_required");
    expect((await j(await post({ ...good, runId: "nope" }))).status).toBe(400);
    expect((await j(await post({ ...good, passes: [{ programId: "x" }] }))).status).toBe(400);
    const foreign = "33333333-3333-4333-8333-333333333333";
    await post({ ...good, passes: [{ programId: foreign, startedAt: "2026-10-26T10:00:00Z", endedAt: null }] });
    expect(events.filter((e) => e.kind === "arrival")).toEqual([]);
  });
  it("an unknown show is a 404; without the migration it says it was NOT saved (501); the run saved but the log missing is reported, not hidden", async () => {
    expect((await j(await post({ ...good, showId: "nope" }))).status).toBe(404);
    runsOn = false;
    expect(await j(await post(good))).toMatchObject({ status: 501, code: "disabled" });
    runsOn = true;
    eventsOn = false;
    expect(await j(await post({ ...good, runId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }))).toMatchObject({ status: 201, eventsRecorded: false });
  });
  it("calling the show is needed to save; watching is enough to list", async () => {
    role = "viewer";
    expect((await j(await post(good))).status).toBe(403);
    expect((await j(await GET(new Request("http://x?showId=s1"), P))).status).toBe(200);
  });
  it("lists named rehearsals for a show; without the migration it says the feature is not enabled here", async () => {
    await post(good);
    const l = await j(await GET(new Request("http://x?showId=s1"), P));
    expect(l.rehearsals[0]).toMatchObject({ runId: RUN, name: "Dress rehearsal 1", showId: "s1" });
    runsOn = false;
    expect(await j(await GET(new Request("http://x"), P))).toMatchObject({ enabled: false, rehearsals: [] });
  });
});
