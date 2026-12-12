import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Skip, Cut, Jump, the run check and the execution log, through the real live handler against an in-memory model
// (lib/server/live-fake-db.ts). The model follows the prepared SQL and the route logic; it is NOT proof about a database.
vi.mock("server-only", () => ({}));
import { makeFakeLive, PROGRAMS } from "./live-fake-db";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({
  logActivity: async () => {},
  logActivityAs: async (_s: unknown, eventId: string, _u: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: "n", created_at: new Date().toISOString() }),
}));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { runLiveAction } = await import("@/lib/server/live-action");

const A = "op-aaaa1111";
const U = { eventId: "event-a", userId: "user-a" };
const send = (body: Record<string, unknown>, actor = U) => runLiveAction(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }), actor);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;
const actuals = () => db.live.item_actuals as Record<string, { actualStart: string | null; actualEnd: string | null; occurrenceId?: string }>;
const RUN_ID = "00000000-0000-4000-8000-0000000000aa";
const kinds = () => db.runEvents.map((e) => e.kind);

beforeEach(() => {
  fake.reset(A);
  db.runEventsEnabled = true;
});
afterEach(() => vi.useRealTimers());

describe("Skip and Cut (KF-105, KF-136)", () => {
  it("Skip needs a reason, moves PAST the next cue, gives it no actual time, and logs who/what/why", async () => {
    expect((await json(await send({ action: "skipCue", clientId: A }))).code).toBe("reason_required");
    expect((await json(await send({ action: "skipCue", clientId: A, reason: "x" }))).code).toBe("reason_required");
    expect(order()).toBe(1);
    await send({ action: "start", clientId: A }); // cue 1 is performed (an arrival), as in a real run
    db.runEvents = [];
    const r = await json(await send({ action: "skipCue", clientId: A, reason: "Speaker running late" }));
    expect(r.status).toBe(200);
    expect(order()).toBe(3); // cue 2 passed over
    expect(actuals().p2).toBeUndefined(); // the skipped cue never "happened": no time credited
    expect(actuals().p3.actualStart).toBeTruthy();
    expect(kinds().sort()).toEqual(["arrival", "command", "departure", "skip"].sort());
    const skip = db.runEvents.find((e) => e.kind === "skip")!;
    expect(skip).toMatchObject({ program_id: "p2", cue_name: "Cue 2", reason: "Speaker running late", action: "skipCue", client_id: A, actor_user_id: "user-a" });
    expect(db.runEvents.find((e) => e.kind === "command")).toMatchObject({ prior_state: { order: 1 }, result_state: { order: 3 } });
    expect(r.execution).toEqual({ enabled: true, recorded: true });
    expect(db.programWrites).toEqual([]); // Skip changes the RUN only, never the plan
  });
  it("Skip of the LAST cue ends the session position cleanly", async () => {
    db.live = { ...db.live, progress_by_session: { "session-a": { currentOrder: 4, startedAt: "2026-01-01T00:00:00.000Z" } } };
    expect((await json(await send({ action: "skipCue", clientId: A, reason: "Not needed" }))).status).toBe(200);
    expect(order()).toBe(6); // past the end (5 cues)
    expect(db.runEvents.find((e) => e.kind === "skip")).toMatchObject({ program_id: "p5" });
  });
  it("nothing to skip at the last cue; unlike Next it is a refusal, not a silent no-op", async () => {
    db.live = { ...db.live, progress_by_session: { "session-a": { currentOrder: 5, startedAt: "2026-01-01T00:00:00.000Z" } } };
    const r = await json(await send({ action: "skipCue", clientId: A, reason: "Because" }));
    expect(r).toMatchObject({ status: 409, code: "nothing_to_skip" });
    expect(order()).toBe(5);
  });
  it("Cut moves the show the same way AND cancels the cue in the plan with the reason (versioned, recoverable)", async () => {
    const r = await json(await send({ action: "cutCue", clientId: A, reason: "Overran the budget" }));
    expect(r).toMatchObject({ status: 200, cut: { recorded: true } });
    expect(order()).toBe(3);
    expect(PROGRAMS.find((p) => p.id === "p2")).toMatchObject({ status: "cut", cancel_reason: "Overran the budget", version: 2 });
    expect(db.runEvents.find((e) => e.kind === "cut")).toMatchObject({ program_id: "p2", reason: "Overran the budget", detail: { planCancelRecorded: true } });
  });
  it("before the planning migration (no cancellation columns) Cut still moves the show and marks the cue cut, and says what was recorded", async () => {
    db.cancelColumns = false;
    const r = await json(await send({ action: "cutCue", clientId: A, reason: "Overran the budget" }));
    expect(r.status).toBe(200);
    expect(PROGRAMS.find((p) => p.id === "p2")).toMatchObject({ status: "cut" });
    expect(PROGRAMS.find((p) => p.id === "p2")!.cancel_reason).toBeUndefined();
    expect(db.runEvents.find((e) => e.kind === "cut")!.reason).toBe("Overran the budget"); // the reason is still in the log
  });
  it("a cue that changed meanwhile is NOT cancelled over someone's edit: the show moves, the answer says the plan was not changed", async () => {
    const p2 = PROGRAMS.find((p) => p.id === "p2")!;
    // another writer bumps the cue between the read and the write: model by making the first lookup stale
    const real = Object.getOwnPropertyDescriptor(p2, "version")!;
    let reads = 0;
    Object.defineProperty(p2, "version", { configurable: true, get: () => (reads++ === 0 ? 1 : 2), set: (v) => Object.defineProperty(p2, "version", { ...real, value: v, writable: true }) });
    const r = await json(await send({ action: "cutCue", clientId: A, reason: "Overran the budget" }));
    expect(r.status).toBe(200);
    expect(r.cut).toMatchObject({ recorded: false, why: "changed", programId: "p2", cueName: "Cue 2" });
    Object.defineProperty(p2, "version", { ...real, value: 1 });
  });
  it("neither works without the CURRENT lease, whatever the role", async () => {
    for (const action of ["skipCue", "cutCue"]) {
      const r = await json(await send({ action, clientId: "op-someone9", reason: "Because" }));
      expect(r.status).toBe(423);
    }
    expect(order()).toBe(1);
    expect(db.runEvents).toEqual([]);
  });
  it("a stale screen is refused before anything is written", async () => {
    const r = await json(await send({ action: "skipCue", clientId: A, reason: "Because", expected: { sessionId: "session-a", order: 3 } }));
    expect(r).toMatchObject({ status: 409, code: "state_changed" });
    expect(order()).toBe(1);
  });
});

describe("occurrences, repeats and passed-over cues (KF-142)", () => {
  it("a forward Jump logs the cues it passed without performing, with the reason; cues already performed are not logged as skipped", async () => {
    await send({ action: "next", maxOrder: 5, clientId: A }); // performs 2
    const r = await json(await send({ action: "jumpTo", order: 5, maxOrder: 5, clientId: A, reason: "Running to time" }));
    expect(r.status).toBe(200);
    const skips = db.runEvents.filter((e) => e.kind === "skip");
    expect(skips.map((e) => e.program_id).sort()).toEqual(["p3", "p4"]);
    expect(skips.every((e) => e.reason === "Running to time" && (e.detail as { via: string }).via === "jump")).toBe(true);
  });
  it("going back to a cue that already ran is a REPEAT with a NEW occurrence id; the first pass stays in the log", async () => {
    await send({ action: "start", clientId: A }); // first pass through cue 1
    await send({ action: "next", maxOrder: 5, clientId: A }); // at 2 (cue 1 departed)
    await send({ action: "previous", minOrder: 1, clientId: A }); // back at 1: a repeat
    const arrivals = db.runEvents.filter((e) => e.kind === "arrival" && e.program_id === "p1");
    expect(arrivals).toHaveLength(2);
    expect(arrivals[0].detail).toMatchObject({ repeat: false });
    expect(arrivals[1].detail).toMatchObject({ repeat: true, previousOccurrenceId: arrivals[0].occurrence_id });
    expect(arrivals[1].occurrence_id).not.toBe(arrivals[0].occurrence_id); // a NEW occurrence; the first pass is still its own record
  });
  it("each arrival carries its own occurrence id and the departure carries the SAME one", async () => {
    await send({ action: "start", clientId: A }); // lands on 1 (fresh arrival)
    await send({ action: "next", maxOrder: 5, clientId: A });
    const arr = db.runEvents.find((e) => e.kind === "arrival" && e.program_id === "p1")!;
    const dep = db.runEvents.find((e) => e.kind === "departure" && e.program_id === "p1")!;
    expect(arr.occurrence_id).toBeTruthy();
    expect(dep.occurrence_id).toBe(arr.occurrence_id);
  });
});

describe("the execution log never gets in the way of Go (KF-141, KF-257)", () => {
  it("without the table, the command works and says the log is not enabled here", async () => {
    db.runEventsEnabled = false;
    const r = await json(await send({ action: "next", maxOrder: 5, clientId: A }));
    expect(r.status).toBe(200);
    expect(r.execution).toEqual({ enabled: false, recorded: false });
    expect(order()).toBe(2);
  });
  it("a failing log write does not fail or undo the command; it is reported as not recorded and is not retried into a duplicate", async () => {
    db.runEventsFail = true;
    const r = await json(await send({ action: "next", maxOrder: 5, clientId: A }));
    expect(r.status).toBe(200);
    expect(r.execution).toEqual({ enabled: true, recorded: false });
    expect(order()).toBe(2);
    expect(db.runEvents).toEqual([]);
  });
  it("a SLOW log is not waited for beyond its small bound: the answer says the record is PENDING (not 'recorded', not 'failed') and the command stands", async () => {
    db.runEventsDelayMs = 4000;
    const t0 = Date.now();
    const r = await json(await send({ action: "next", maxOrder: 5, clientId: A }));
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.status).toBe(200);
    expect(r.execution).toEqual({ enabled: true, recorded: null, pending: true });
    expect(order()).toBe(2);
  }, 10_000);
  it("a duplicate delivery of one command is logged ONCE (the replay is answered before anything is written)", async () => {
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    try {
      const body = { action: "next", maxOrder: 5, clientId: A, commandId: "00000000-0000-4000-8000-000000000042" };
      await send(body);
      const again = await json(await send(body));
      expect(again.replayed).toBe(true);
      expect(db.runEvents.filter((e) => e.kind === "command")).toHaveLength(1);
      expect(order()).toBe(2);
    } finally {
      delete process.env.LIVE_COMMAND_RECEIPTS;
    }
  });
});

describe("the RUN a screen is driving (KF-133, KF-253)", () => {
  const liveRun = (id = RUN_ID) => ({ id, event_id: "event-a", show_id: "session-a", kind: "live", state: "running", basis_kind: "draft", basis_issue_id: null, basis_version_number: null, basis_hash: "a".repeat(64), basis_snapshot: { schema: 1, sessions: [] }, started_at: "2026-01-01T00:00:00Z", ended_at: null, started_by_user_id: null });
  it("a matching run id passes; a different run is refused as 'state changed' with nothing written", async () => {
    db.runsEnabled = true;
    db.runs = [liveRun()];
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A, expected: { runId: RUN_ID } }))).status).toBe(200);
    const stale = await json(await send({ action: "next", maxOrder: 5, clientId: A, expected: { runId: "00000000-0000-4000-8000-0000000000bb" } }));
    expect(stale).toMatchObject({ status: 409, code: "state_changed" });
    expect(order()).toBe(2);
  });
  it("when the run cannot be established the command is REFUSED (fail closed), never guessed", async () => {
    db.runsEnabled = false; // the table is not there / not readable
    const r = await json(await send({ action: "next", maxOrder: 5, clientId: A, expected: { runId: RUN_ID } }));
    expect(r).toMatchObject({ status: 409, code: "context_unverifiable" });
    expect(order()).toBe(1);
    expect(db.runEvents).toEqual([]);
  });
  it("a run that has already ended is not the live run", async () => {
    db.runsEnabled = true;
    db.runs = [{ ...liveRun(), state: "ended", ended_at: "2026-01-01T01:00:00Z" }];
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A, expected: { runId: RUN_ID } }))).code).toBe("state_changed");
  });
  it("a malformed run id is a 400", async () => {
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A, expected: { runId: "nope" } }))).code).toBe("bad_expected");
  });
});
