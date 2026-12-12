import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { endLiveRun, getRunningRun, resolveBasis, runDrift, startLiveRun } = await import("./runs");
import { buildPlanSnapshot, hashPlanSnapshot } from "@/lib/plan/snapshot";
import type { Program, Session } from "@/lib/types";

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({ id, order, type: "item", title: `Cue ${order}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...over }) as Program;
const sessions = (items: Program[]): Session[] => [{ id: "s1", sheetName: "s1", eventName: "E", dayLabel: "D", sessionLabel: "AM", partitions: [], items }];
const A = [prog("a", 1), prog("b", 2), prog("c", 3)];

// In-memory runs + plan_issues, enough for the queries the module makes.
type Row = Record<string, unknown>;
function fake(opts: { runsMissing?: boolean; issues?: Row[] } = {}) {
  const runs: Row[] = [];
  const log: string[] = [];
  const client = {
    from(table: string) {
      const f: [string, unknown][] = [];
      let patch: Row | null = null;
      let insert: Row | null = null;
      const q: Record<string, unknown> = {};
      const rows = () => (table === "runs" ? runs : table === "plan_issues" ? (opts.issues ?? []) : []).filter((r) => f.every(([k, v]) => r[k] === v));
      q.select = () => q;
      q.eq = (k: string, v: unknown) => (f.push([k, v]), q);
      q.order = () => q;
      q.limit = () => q;
      q.insert = (r: Row) => ((insert = r), q);
      q.update = (p: Row) => ((patch = p), q);
      const run = async (single: boolean) => {
        if (table === "runs" && opts.runsMissing) return { data: null, error: { code: "42P01" } };
        if (insert) {
          log.push("insert");
          if (runs.some((r) => r.show_id === insert!.show_id && r.kind === "live" && r.state === "running")) return { data: null, error: { code: "23505" } };
          const row = { id: `run-${runs.length + 1}`, started_at: "t", ended_at: null, ...insert };
          runs.push(row);
          return { data: row, error: null };
        }
        if (patch) {
          log.push("update");
          for (const r of rows()) Object.assign(r, patch);
          return { data: null, error: null };
        }
        const r = rows();
        return { data: single ? (r[0] ?? null) : r, error: null };
      };
      q.single = () => run(true);
      q.maybeSingle = () => run(true);
      q.then = (res: (v: unknown) => void) => run(false).then(res);
      return q;
    },
  };
  return { client: client as never, runs, log };
}

describe("run records", () => {
  it("a start with no matching issue pins the DRAFT and stores the plan it started from", async () => {
    const { client, runs } = fake();
    const r = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    expect(r).toMatchObject({ enabled: true, ok: true, value: { created: true, run: { kind: "live", state: "running", basis: { kind: "draft" } } } });
    expect(runs[0].basis_snapshot).toEqual(buildPlanSnapshot(sessions(A)));
    expect(runs[0].basis_hash).toBe(hashPlanSnapshot(buildPlanSnapshot(sessions(A))));
  });
  it("a start whose plan matches an issued version pins THAT issue (number and hash)", async () => {
    const hash = hashPlanSnapshot(buildPlanSnapshot(sessions(A)));
    const { client } = fake({ issues: [{ id: "iss-3", event_id: "e1", version_number: 3, content_hash: hash }] });
    const r = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    expect(r).toMatchObject({ ok: true, value: { run: { basis: { kind: "issue", issueId: "iss-3", versionNumber: 3, contentHash: hash } } } });
    expect((await resolveBasis(client, "e1", sessions([...A, prog("d", 4)]))).basis.kind).toBe("draft"); // a different plan is a draft
  });
  it("starting twice returns the SAME run; there is never a second running live run", async () => {
    const { client, runs } = fake();
    const one = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    const two = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u2" }, sessions: sessions(A) });
    expect(two).toMatchObject({ ok: true, value: { created: false } });
    expect((two as { value: { run: { id: string } } }).value.run.id).toBe((one as { value: { run: { id: string } } }).value.run.id);
    expect(runs).toHaveLength(1);
  });
  it("ending closes only that run's state; a later start is a NEW run and the old record is untouched", async () => {
    const { client, runs } = fake();
    await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    expect(await endLiveRun(client, { eventId: "e1", showId: "s1", state: "ended" })).toMatchObject({ ok: true, value: { ended: true } });
    expect(runs[0]).toMatchObject({ state: "ended" });
    expect(await endLiveRun(client, { eventId: "e1", showId: "s1", state: "ended" })).toMatchObject({ value: { ended: false } }); // nothing running
    const again = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    expect(again).toMatchObject({ value: { created: true } });
    expect(runs).toHaveLength(2);
    expect(runs[0].state).toBe("ended"); // the first run's record is not overwritten
  });
  it("before the migration every call says 'not enabled' and writes nothing", async () => {
    const { client, runs } = fake({ runsMissing: true });
    expect(await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: null }, sessions: sessions(A) })).toEqual({ enabled: false });
    expect(await getRunningRun(client, "e1", "s1")).toEqual({ enabled: false });
    expect(await endLiveRun(client, { eventId: "e1", showId: "s1", state: "aborted" })).toEqual({ enabled: false });
    expect(runs).toEqual([]);
  });
  it("drift compares the CURRENT plan with the plan the run started from, and reviews it for the live window", async () => {
    const { client } = fake();
    const started = await startLiveRun(client, { eventId: "e1", showId: "s1", actor: { userId: "u1" }, sessions: sessions(A) });
    const run = (started as { value: { run: Parameters<typeof runDrift>[0] } }).value.run;
    expect(runDrift(run, sessions(A), { sessionId: "s1", currentOrder: 1 }).identical).toBe(true);
    const edited = [prog("a", 1), prog("b", 2, { presenter: "New" }), prog("c", 3)];
    const d = runDrift(run, sessions(edited), { sessionId: "s1", currentOrder: 1 });
    expect(d.identical).toBe(false);
    expect(d.review).toMatchObject({ critical: true });
    expect(d.review.affectedCues[0]).toMatchObject({ id: "b", inLiveWindow: true });
  });
});
