import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-11 and KF-12 through the real live handler and the real runs module over the in-memory model (lib/server/live-fake-db.ts). The model follows the route logic; it is NOT proof about a database. The same scenarios run against the real
// isolated database in e2e/live-run-history.spec.ts.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "./live-fake-db";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async () => {} }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => [{ id: "session-a", sheetName: "a", eventName: "E", dayLabel: "D", sessionLabel: "S", partitions: [], items: [] }] }));
const { runLiveAction } = await import("@/lib/server/live-action");

const A = "op-aaaa1111";
const U = { eventId: "event-a", userId: "user-a" };
const send = async (body: Record<string, unknown>) => {
  const r = await runLiveAction(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", clientId: A, ...body }) }), U);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, ...(await r.json()) } as Record<string, any>;
};
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"]?.currentOrder ?? null;
const actuals = () => db.live.item_actuals as Record<string, { actualStart: string | null; actualEnd: string | null }>;
const runIdsOf = (kind: string, action?: string) => db.runEvents.filter((e) => e.kind === kind && (!action || e.action === action)).map((e) => e.run_id);
const commandOf = (action: string) => db.runEvents.filter((e) => e.kind === "command" && e.action === action).at(-1)!;

beforeEach(() => {
  fake.reset(A);
  db.runEventsEnabled = true;
  db.runsEnabled = true;
  db.live = { ...db.live, progress_by_session: {}, item_actuals: {} }; // a show not started yet
});

/** Start, then walk to cue `to`. */
async function runTo(to: number) {
  expect((await send({ action: "start" })).status).toBe(200);
  for (let i = 1; i < to; i++) expect((await send({ action: "next", maxOrder: 5 })).status).toBe(200);
}
const stateOf = () => db.runs.map((r) => ({ id: r.id as string, state: r.state as string, ended_at: r.ended_at as string | null }));

describe("KF-11: Finish and the commands after a recovery belong to a run", () => {
  it("Finish, and the last cue's departure it causes, are recorded in the run that Finish ends", async () => {
    await runTo(5);
    const runId = db.runs[0].id as string;
    db.runEvents = [];
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    expect(stateOf()).toEqual([{ id: runId, state: "ended", ended_at: expect.any(String) }]);
    expect(commandOf("finish").run_id).toBe(runId);
    expect(runIdsOf("departure")).toEqual([runId]);
    expect(db.runEvents.every((e) => e.run_id === runId), "every record written by Finish carries the run").toBe(true);
  });

  it("Reset session progress is recorded in the run it aborts", async () => {
    await runTo(3);
    const runId = db.runs[0].id as string;
    db.runEvents = [];
    expect((await send({ action: "resetSession", sessionId: "session-a" })).status).toBe(200);
    expect(stateOf()[0]).toMatchObject({ id: runId, state: "aborted" });
    expect(commandOf("resetSession").run_id).toBe(runId);
  });

  it("recovery from Finish (Previous) opens a NEW run; the ended run and its records are left exactly as they were", async () => {
    await runTo(5);
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    const first = db.runs[0].id as string;
    const endedAt = db.runs[0].ended_at;
    const beforeEvents = JSON.stringify(db.runEvents.filter((e) => e.run_id === first));
    expect(order()).toBe(6);

    const r = await send({ action: "previous", minOrder: 1 });
    expect(r.status).toBe(200);
    expect(order()).toBe(5);
    expect(db.runs).toHaveLength(2);
    const second = db.runs[1].id as string;
    expect(second).not.toBe(first);
    expect(db.runs[1]).toMatchObject({ state: "running", show_id: "session-a", kind: "live" });
    expect(db.runs[0]).toMatchObject({ state: "ended", ended_at: endedAt }); // history preserved
    expect(JSON.stringify(db.runEvents.filter((e) => e.run_id === first))).toBe(beforeEvents);
    expect(commandOf("previous").run_id, "the recovery command is in the new run").toBe(second);
    expect(commandOf("previous").detail).toMatchObject({ recoveredFromFinish: true, continuesRunId: first });

    // and what follows stays in that run
    expect((await send({ action: "previous", minOrder: 1 })).status).toBe(200); // a second Previous: now inside the live run, not a recovery
    expect(order()).toBe(4);
    expect(commandOf("previous").run_id).toBe(second);
    expect(commandOf("previous").detail).not.toHaveProperty("recoveredFromFinish");
    expect(db.runs, "still two runs").toHaveLength(2);
    expect((await send({ action: "next", maxOrder: 5 })).status).toBe(200);
    expect(commandOf("next").run_id).toBe(second);
    expect((await send({ action: "togglePause" })).status).toBe(200);
    expect(commandOf("togglePause").run_id).toBe(second);
  });

  it("recovery by Jump from the finished position opens a new run the same way; an ordinary Previous or Jump opens none", async () => {
    await runTo(3);
    expect((await send({ action: "previous", minOrder: 1 })).status).toBe(200);
    expect((await send({ action: "jumpTo", order: 4, maxOrder: 5 })).status).toBe(200);
    expect(db.runs, "no new run while the show is live").toHaveLength(1);
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    expect((await send({ action: "jumpTo", order: 2, maxOrder: 5 })).status).toBe(200);
    expect(db.runs).toHaveLength(2);
    expect(commandOf("jumpTo").run_id).toBe(db.runs[1].id);
  });

  it("the run fence applies after a recovery: the new run id passes, the ended run's id is refused with nothing written", async () => {
    await runTo(5);
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    const first = db.runs[0].id as string;
    expect((await send({ action: "previous", minOrder: 1 })).status).toBe(200);
    const second = db.runs[1].id as string;
    const stale = await send({ action: "next", maxOrder: 5, expected: { runId: first } });
    expect(stale).toMatchObject({ status: 409, code: "state_changed" });
    expect(order()).toBe(5);
    const ok = await send({ action: "togglePause", expected: { runId: second } });
    expect(ok.status).toBe(200);
  });

  it("without the runs table a recovery still works, records nothing about a run and does not guess one", async () => {
    await runTo(5);
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    db.runsEnabled = false;
    db.runEvents = [];
    expect((await send({ action: "previous", minOrder: 1 })).status).toBe(200);
    expect(order()).toBe(5);
    expect(commandOf("previous").run_id).toBeNull();
  });

  it("a plain Previous inside a live run is not a recovery and carries no recovery flag", async () => {
    await runTo(3);
    expect((await send({ action: "previous", minOrder: 1 })).status).toBe(200);
    expect(commandOf("previous").detail).not.toHaveProperty("recoveredFromFinish");
  });
});

describe("KF-12: a new run starts with no cue times from an earlier run", () => {
  it("after Reset session progress and Start, only the cue the new run is on has a time; the earlier times are kept in the record of the start", async () => {
    await runTo(4); // cues 1-3 have times, cue 4 is live
    const old = JSON.parse(JSON.stringify(actuals())) as typeof db.live.item_actuals;
    expect(Object.keys(actuals()).sort()).toEqual(["p1", "p2", "p3", "p4"]);
    expect((await send({ action: "resetSession", sessionId: "session-a" })).status).toBe(200);
    expect(Object.keys(actuals()).sort(), "the reset itself leaves the times (the report shows them as history until a new run starts)").toEqual(["p1", "p2", "p3", "p4"]);

    db.runEvents = [];
    expect((await send({ action: "start" })).status).toBe(200);
    expect(Object.keys(actuals()), "only the landing cue").toEqual(["p1"]);
    expect(actuals().p1.actualEnd).toBeNull();
    const cleared = (commandOf("start").detail as { clearedActuals?: Record<string, unknown> }).clearedActuals;
    expect(cleared, "what was cleared is preserved in the run record, not lost").toEqual(old);
    expect(db.runs.map((r) => r.state)).toEqual(["aborted", "running"]); // the aborted run is still there
  });

  it("the projection of the new run does not read an earlier run's times as 'replaying an earlier item'", async () => {
    const { computeRundownProjection } = await import("@/lib/timing");
    await runTo(5);
    expect((await send({ action: "resetSession", sessionId: "session-a" })).status).toBe(200);
    expect((await send({ action: "start" })).status).toBe(200);
    const items = [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, order: n, durationMinutes: 10, status: "confirmed", scheduledStart: null, scheduledEnd: null, title: `Cue ${n}` }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const session: any = { id: "session-a", items, partitions: [], dayLabel: "D", sessionLabel: "S" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state: any = { progressBySession: db.live.progress_by_session, itemActuals: db.live.item_actuals, pausedAt: null };
    expect(computeRundownProjection(session, state, new Date()).isReplayingEarlierItem).toBe(false);
  });

  it("Start after Finish clears the finished run's times the same way", async () => {
    await runTo(5);
    expect((await send({ action: "finish", maxOrder: 5 })).status).toBe(200);
    expect((await send({ action: "start" })).status).toBe(200);
    expect(Object.keys(actuals())).toEqual(["p1"]);
  });

  it("a repeated Start inside a live run (a double click) is not a new run and keeps the times", async () => {
    await runTo(3);
    const before = Object.keys(actuals()).sort();
    expect((await send({ action: "start" })).status).toBe(200);
    expect(Object.keys(actuals()).sort()).toEqual(before.includes("p1") ? [...new Set([...before, "p1"])].sort() : before);
    expect(Object.keys(actuals()).length, "the earlier cues are still timed").toBeGreaterThanOrEqual(3);
  });

  it("another show's times are never touched", async () => {
    await runTo(3);
    db.live = { ...db.live, item_actuals: { ...actuals(), b1: { actualStart: "2026-01-01T00:00:00.000Z", actualEnd: "2026-01-01T00:10:00.000Z" } } };
    expect((await send({ action: "resetSession", sessionId: "session-a" })).status).toBe(200);
    expect((await send({ action: "start" })).status).toBe(200);
    expect(actuals().b1).toEqual({ actualStart: "2026-01-01T00:00:00.000Z", actualEnd: "2026-01-01T00:10:00.000Z" });
  });
});
