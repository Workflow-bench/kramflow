import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildPlanSnapshot } from "@/lib/plan/snapshot";
import type { Program, Session } from "@/lib/types";

let runResult: unknown;
vi.mock("@/lib/server/runs", () => ({ getRunningRun: async () => runResult }));
const { amendmentGate, approvalSummary } = await import("./amendment-gate");

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({ id, order, type: "item", title: `Cue ${order}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...over }) as Program;
const plan = (items: Program[]): Session[] => [{ id: "s1", sheetName: "s1", eventName: "E", dayLabel: "D", sessionLabel: "AM", partitions: [], items }];
const base = [prog("a", 1), prog("b", 2), prog("c", 3), prog("d", 4), prog("e", 5)];

let liveRow: Record<string, unknown> | null;
let liveError: unknown;
let liveThrows = false;
let issuesError: unknown;
let latestIssue: unknown;
const client = {
  from: (t: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
    q.single = async () => {
      if (liveThrows) throw new Error("network");
      return { data: liveRow, error: liveError ?? (liveRow ? null : { code: "x" }) };
    };
    q.then = (res: (v: unknown) => void) => res(t === "plan_issues" && issuesError ? { data: null, error: issuesError } : { data: t === "plan_issues" ? (latestIssue ? [latestIssue] : []) : [], error: null });
    return q;
  },
} as never;

beforeEach(() => {
  liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 2 } } };
  latestIssue = { snapshot: buildPlanSnapshot(plan(base)) };
  runResult = { enabled: false };
  liveError = null;
  liveThrows = false;
  issuesError = null;
});
const edited = [...base.slice(0, 2), prog("c", 3, { presenter: "New" }), ...base.slice(3)];

describe("amendment gate", () => {
  it("gates a critical change while a show is running, using the latest issue as the baseline when there is no run record", async () => {
    const g = await amendmentGate(client, "e1", plan(edited));
    expect(g).toMatchObject({ state: "gated", review: { critical: true } });
  });
  it("uses the RUN's stored plan as the baseline when there is one (what the live show actually follows)", async () => {
    latestIssue = null;
    runResult = { enabled: true, ok: true, value: { basisSnapshot: buildPlanSnapshot(plan(base)) } };
    expect(await amendmentGate(client, "e1", plan(edited))).toMatchObject({ state: "gated" });
  });
  it("does not gate when nothing is running: not started, finished, or no active show", async () => {
    liveRow = { active_session_id: "s1", progress_by_session: {} };
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "clear" });
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 6 } } }; // finished: 5 cues, position 6
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "clear" });
    liveRow = { active_session_id: null, progress_by_session: {} };
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "clear" });
  });
  it("does not gate a change far from the live window, or a minor one, and has nothing to compare without a baseline", async () => {
    expect(await amendmentGate(client, "e1", plan([...base.slice(0, 4), prog("e", 5, { presenter: "Late" })]))).toEqual({ state: "clear" });
    expect(await amendmentGate(client, "e1", plan([...base.slice(0, 2), prog("c", 3, { notes: "n" }), ...base.slice(3)]))).toEqual({ state: "clear" });
    latestIssue = null;
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "clear" });
  });
  it("UNKNOWN, never clear: a failed live-state read, a missing row, a thrown read and a malformed row", async () => {
    liveError = { code: "57014", message: "timeout" };
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 2 } } };
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "unknown", reason: "live-state-unreadable" });
    liveError = null;
    liveRow = null;
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "unknown", reason: "live-state-unreadable" });
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 2 } } };
    liveThrows = true;
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "unknown", reason: "live-state-unreadable" });
    liveThrows = false;
    for (const bad of [{ active_session_id: 7, progress_by_session: {} }, { active_session_id: "s1", progress_by_session: "x" }, { active_session_id: "s1", progress_by_session: { s1: { currentOrder: "2" } } }]) {
      liveRow = bad;
      expect((await amendmentGate(client, "e1", plan(edited))).state).toBe("unknown");
    }
  });
  it("UNKNOWN when the run record or the baseline cannot be read; clear only when it was read and there is none", async () => {
    runResult = { enabled: true, ok: false, message: "Couldn't read the run." };
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "unknown", reason: "run-unreadable" });
    runResult = { enabled: false };
    issuesError = { code: "57014", message: "timeout" };
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "unknown", reason: "baseline-unreadable" });
    issuesError = { code: "42P01", message: "relation plan_issues does not exist" }; // issuing is itself not enabled: nothing to gate
    expect(await amendmentGate(client, "e1", plan(edited))).toEqual({ state: "clear" });
  });
  it("removing cues from the edit never proves a running show finished: the position is judged against the plan the show follows", async () => {
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 4 } } };
    // the edit deletes every cue after the second: position 4 is "beyond the edited list" but the show is still running
    const shrunk = plan(base.slice(0, 2));
    expect((await amendmentGate(client, "e1", shrunk)).state).toBe("gated");
    // truly finished by the followed plan (5 cues, position 6): clear
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 6 } } };
    expect(await amendmentGate(client, "e1", shrunk)).toEqual({ state: "clear" });
  });
  it("the stored approval summary names cues, roles and outputs but never the plan", async () => {
    const g = await amendmentGate(client, "e1", plan(edited));
    if (g.state !== "gated") throw new Error("expected gate");
    const s = approvalSummary(g.review);
    expect(s).toMatchObject({ roles: ["Presenters"], outputs: ["Green Room"], affectedCues: [{ id: "c", inLiveWindow: true }] });
    expect(JSON.stringify(s)).not.toContain("snapshot");
  });
});
