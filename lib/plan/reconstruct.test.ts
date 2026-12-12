import { describe, expect, it } from "vitest";
import type { RunEventRow } from "./execution-log";
import { reconstructAt } from "./reconstruct";

const ev = (seq: number, kind: RunEventRow["kind"], programId: string | null = null, extra: Partial<RunEventRow> = {}): RunEventRow => ({ id: `e${seq}`, seq, kind, programId, occurredAt: `2026-11-01T10:0${seq}:00Z`, runId: "r", actorUserId: null, actorName: null, clientId: null, commandId: null, correlationId: null, issueId: null, issueVersion: null, ...extra });
const log: RunEventRow[] = [ev(1, "arrival", "a"), ev(2, "departure", "a"), ev(3, "skip", "b"), ev(4, "arrival", "c"), ev(5, "cut", "d"), ev(6, "arrival", "a"), ev(7, "note", null, { note: "applause" })];

describe("reconstructAt (KF-147)", () => {
  it("rebuilds the whole run from the log alone", () => {
    const s = reconstructAt(log);
    expect(s).toMatchObject({ currentProgramId: "a", performed: ["a", "c"], skipped: ["b"], cut: ["d"], performances: { a: 2, c: 1 }, events: 7, atSeq: 7 });
  });
  it("rebuilds any earlier moment, and the same input gives the same answer", () => {
    const at4 = reconstructAt(log, 4);
    expect(at4).toMatchObject({ currentProgramId: "c", performed: ["a", "c"], skipped: ["b"], cut: [], events: 4 });
    expect(reconstructAt(log, 4)).toEqual(at4);
  });
  it("is independent of the order the rows arrive in", () => {
    expect(reconstructAt([...log].reverse())).toEqual(reconstructAt(log));
  });
  it("a skipped cue that is later performed is no longer skipped; a skip of an already-performed cue is not recorded as skipped", () => {
    expect(reconstructAt([ev(1, "skip", "b"), ev(2, "arrival", "b")]).skipped).toEqual([]);
    expect(reconstructAt([ev(1, "arrival", "b"), ev(2, "skip", "b")]).skipped).toEqual([]);
  });
  it("follows the paused flag recorded on each event and says nothing is current for an empty log", () => {
    expect(reconstructAt([ev(1, "command", null, { resultState: { sessionId: "s", order: 1, paused: true } })]).paused).toBe(true);
    expect(reconstructAt([])).toMatchObject({ currentProgramId: null, events: 0, atSeq: null });
  });
});
