import { describe, expect, it } from "vitest";
import { deriveScheduleChecksView, interpretProgramsResponse } from "./schedule-checks-view";
import type { CheckCue, CheckPartition } from "./schedule-checks";

// KF-004 check 4: the viewed-session lifecycle rules, through the same
// function the Plan page calls (not a copy of its logic).

interface Row {
  id: string;
  session: string;
  order: number;
  start: string;
  end: string;
  dur: number;
  part: string | null;
}
const toCue = (r: Row): CheckCue => ({
  id: r.id, name: r.id, order: r.order, type: "item", partitionId: r.part, timeIsComputed: false,
  start: r.start, end: r.end, durationMinutes: r.dur, auditoriumId: null,
});
const P: CheckPartition = { id: "p", label: "Morning", startTime: "9:00 AM" };
const overlapping = (session: string): Row[] => [
  { id: "a", session, order: 1, start: "10:00 AM", end: "10:30 AM", dur: 30, part: "p" },
  { id: "b", session, order: 2, start: "10:25 AM", end: "10:45 AM", dur: 20, part: "p" },
];
const view = (over: Partial<Parameters<typeof deriveScheduleChecksView<Row>>[0]>) =>
  deriveScheduleChecksView<Row>({
    viewedSessionId: "s1",
    viewedPartitions: [P],
    rows: overlapping("s1"),
    rowsSessionId: "s1",
    rowsErrorFor: null,
    toCue,
    rowSessionId: (r) => r.session,
    ...over,
  });

describe("viewed-session lifecycle", () => {
  it("matched rows and partitions give a result for the viewed session", () => {
    const v = view({});
    expect(v.status).toBe("ready");
    expect(v.result?.issues.map((i) => i.id)).toEqual(["overlap:a+b"]);
  });

  it("while another session's rows are still held, nothing is shown for the viewed one (no flash of stale diagnostics)", () => {
    const v = view({ viewedSessionId: "s2", viewedPartitions: [P], rows: overlapping("s1"), rowsSessionId: "s1" });
    expect(v).toEqual({ status: "checking", result: null, refreshFailed: false });
  });

  it("rows relabelled with the right session id but fetched for another still don't pass", () => {
    expect(view({ viewedSessionId: "s2", rows: overlapping("s2"), rowsSessionId: "s1" }).status).toBe("checking");
    expect(view({ rows: overlapping("other"), rowsSessionId: "s1" }).status).toBe("checking"); // rows disagree with their own tag
  });

  it("before sessions or rows load it is checking, never a clean result", () => {
    expect(view({ viewedSessionId: null }).status).toBe("checking");
    expect(view({ viewedSessionId: "" }).status).toBe("checking");
    expect(view({ viewedPartitions: null }).status).toBe("checking");
    expect(view({ rows: null, rowsSessionId: null }).status).toBe("checking");
  });

  it("a failed first load (no rows at all) is an error, not 'checking' and not clean", () => {
    // Rejected network, unreadable body and HTTP failure all leave rows null.
    expect(view({ rows: null, rowsSessionId: null, rowsErrorFor: "s1" })).toEqual({ status: "error", result: null, refreshFailed: false });
    // ...even before the sessions store has resolved the viewed session's partitions.
    expect(view({ rows: null, rowsSessionId: null, rowsErrorFor: "s1", viewedPartitions: null }).status).toBe("error");
  });

  it("a failed load while ANOTHER session's rows are held is an error for the viewed one, never their result", () => {
    const v = view({ viewedSessionId: "s2", rows: overlapping("s1"), rowsSessionId: "s1", rowsErrorFor: "s2" });
    expect(v).toEqual({ status: "error", result: null, refreshFailed: false });
  });

  it("a background failure keeps the viewed session's last-good result, flagged as not refreshed", () => {
    const v = view({ rowsErrorFor: "s1" });
    expect(v.status).toBe("ready");
    expect(v.refreshFailed).toBe(true);
    expect(v.result?.issues.map((i) => i.id)).toEqual(["overlap:a+b"]);
  });

  it("an error recorded for a session no longer viewed has no effect", () => {
    expect(view({ rowsErrorFor: "s2" })).toMatchObject({ status: "ready", refreshFailed: false });
    expect(view({ rows: null, rowsSessionId: null, rowsErrorFor: "s2" }).status).toBe("checking");
  });

  it("retry recovery: clearing the error and loading rows returns to a normal result", () => {
    expect(view({ rows: null, rowsSessionId: null, rowsErrorFor: "s1" }).status).toBe("error");
    expect(view({ rows: null, rowsSessionId: null, rowsErrorFor: null }).status).toBe("checking"); // retry in flight
    expect(view({ rowsErrorFor: null })).toMatchObject({ status: "ready", refreshFailed: false });
  });

  it("an empty but successfully loaded session is ready with nothing to report", () => {
    const v = view({ rows: [], rowsSessionId: "s1" });
    expect(v.status).toBe("ready");
    expect(v.result?.issueCount).toBe(0);
  });

  it("rows naming a section the partitions input lacks are 'inputs changed', not a guess", () => {
    const rows = overlapping("s1").map((r) => ({ ...r, part: "newly-created" }));
    expect(view({ rows })).toEqual({ status: "inputs-changed", result: null, refreshFailed: false });
  });

  it("recomputes from current inputs after an edit, delete, undo and reorder, using ids rather than positions", () => {
    const base = overlapping("s1");
    const ids = (rows: Row[]) => view({ rows }).result?.issues.map((i) => i.id);
    expect(ids(base)).toEqual(["overlap:a+b"]);
    // edit: b moves later → the overlap becomes a gap
    expect(ids(base.map((r) => (r.id === "b" ? { ...r, start: "10:40 AM", end: "11:00 AM" } : r)))).toEqual(["gap:a+b"]);
    // delete b → nothing; undo (same rows back) → the same issue id returns
    expect(ids(base.filter((r) => r.id !== "b"))).toEqual([]);
    expect(ids([...base.filter((r) => r.id !== "b"), base[1]].sort((x, y) => x.order - y.order))).toEqual(["overlap:a+b"]);
    // reorder (swap sort order): ids stay attached to their cues; the pair is still a/b
    const swapped = base.map((r) => ({ ...r, order: r.id === "a" ? 2 : 1 }));
    expect(ids(swapped)?.length).toBe(1);
    expect(view({ rows: swapped }).result?.issues[0].cueIds.sort()).toEqual(["a", "b"]);
    // anchor update: new section start only changes computed cues; fixed ones are unaffected
    expect(view({ viewedPartitions: [{ ...P, startTime: "8:00 AM" }] }).result?.issues.map((i) => i.id)).toEqual(["overlap:a+b"]);
  });

  it("search is not an input: the function only ever sees the full row set", () => {
    // The page passes `rows`, never `filteredRows`; the signature has no filter argument.
    const full = overlapping("s1");
    expect(view({ rows: full }).result?.issueCount).toBe(1);
  });
});

describe("interpretProgramsResponse: what counts as a failed load", () => {
  it("accepts OK answers, including an absent programs list as an empty session", () => {
    expect(interpretProgramsResponse(true, { ok: true, programs: [{ id: "x" }] })).toEqual({ ok: true, rows: [{ id: "x" }] });
    expect(interpretProgramsResponse(true, { ok: true, programs: [] })).toEqual({ ok: true, rows: [] });
    expect(interpretProgramsResponse(true, { ok: true })).toEqual({ ok: true, rows: [] });
  });
  it("treats HTTP failure, ok:false, non-object and malformed bodies as failures, never as empty", () => {
    expect(interpretProgramsResponse(false, { ok: true, programs: [] })).toEqual({ ok: false });
    expect(interpretProgramsResponse(true, { ok: false, error: "x" })).toEqual({ ok: false });
    expect(interpretProgramsResponse(true, null)).toEqual({ ok: false });
    expect(interpretProgramsResponse(true, "oops")).toEqual({ ok: false });
    expect(interpretProgramsResponse(true, { ok: true, programs: "nope" })).toEqual({ ok: false });
  });
});
