import { describe, expect, it } from "vitest";
import { cueFacts, diffActuals, effectiveOccurrences, passedOver, type RunEventRow } from "./execution-log";

const row = (seq: number, over: Partial<RunEventRow>): RunEventRow => ({ id: `e${seq}`, seq, occurredAt: `2026-10-26T10:0${seq}:00.000Z`, runId: "r1", actorUserId: "u1", actorName: "Pat", clientId: "op-a", commandId: null, correlationId: null, issueId: null, issueVersion: null, kind: "command", ...over });

describe("diffActuals", () => {
  it("a new arrival and a departure are separate records with their occurrence ids", () => {
    const before = { a: { actualStart: "t0", actualEnd: null, occurrenceId: "o1" } };
    const after = { a: { actualStart: "t0", actualEnd: "t1", occurrenceId: "o1" }, b: { actualStart: "t1", actualEnd: null, occurrenceId: "o2" } };
    expect(diffActuals(before, after, { a: "Welcome", b: "Keynote" })).toEqual([
      { kind: "departure", programId: "a", cueName: "Welcome", occurrenceId: "o1" },
      { kind: "arrival", programId: "b", cueName: "Keynote", occurrenceId: "o2", detail: { repeat: false, previousOccurrenceId: null } },
    ]);
  });
  it("going back to a cue that already ran is a REPEAT with a NEW occurrence id, not a rewrite of the first", () => {
    const before = { a: { actualStart: "t0", actualEnd: "t1", occurrenceId: "o1" } };
    const after = { a: { actualStart: "t5", actualEnd: null, occurrenceId: "o9" } };
    expect(diffActuals(before, after)).toEqual([{ kind: "arrival", programId: "a", cueName: null, occurrenceId: "o9", detail: { repeat: true, previousOccurrenceId: "o1" } }]);
  });
  it("nothing changed, nothing logged", () => {
    const x = { a: { actualStart: "t0", actualEnd: null, occurrenceId: "o1" } };
    expect(diffActuals(x, x)).toEqual([]);
  });
});

describe("passedOver", () => {
  const cues = [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, order: n }));
  it("a forward jump passes the cues between that were never performed, and not ones already performed", () => {
    expect(passedOver(1, 5, cues, { c3: { actualStart: "t", actualEnd: "t" } })).toEqual(["c2", "c4"]);
  });
  it("an adjacent move, a backward move and a start pass nothing", () => {
    expect(passedOver(2, 3, cues, {})).toEqual([]);
    expect(passedOver(4, 1, cues, {})).toEqual([]);
    expect(passedOver(null, 3, cues, {})).toEqual([]);
  });
});

describe("effective occurrences with corrections (the log is never rewritten)", () => {
  const events = [
    row(1, { kind: "arrival", occurrenceId: "o1", programId: "a", cueName: "Welcome", occurredAt: "2026-10-26T10:00:00.000Z" }),
    row(2, { kind: "departure", occurrenceId: "o1", programId: "a", occurredAt: "2026-10-26T10:05:00.000Z" }),
    row(3, { kind: "arrival", occurrenceId: "o2", programId: "a", cueName: "Welcome", occurredAt: "2026-10-26T10:20:00.000Z", detail: { repeat: true } }),
  ];
  it("a cue performed twice stays two occurrences, the second flagged as a repeat", () => {
    const o = effectiveOccurrences(events);
    expect(o.map((x) => [x.occurrenceId, x.repeat])).toEqual([["o1", false], ["o2", true]]);
  });
  it("a log correction overlays the time and flags it; the original event is untouched", () => {
    const corrected = [...events, row(4, { kind: "correction", correctsEventId: "e2", detail: { type: "log-correction", field: "actualEnd", value: "2026-10-26T10:04:00.000Z" }, reason: "Wrong time captured" })];
    const o = effectiveOccurrences(corrected).find((x) => x.occurrenceId === "o1")!;
    expect(o).toMatchObject({ actualEnd: "2026-10-26T10:04:00.000Z", corrected: true });
    expect(corrected[1].occurredAt).toBe("2026-10-26T10:05:00.000Z");
  });
  it("a compensating action never rewrites a time", () => {
    const withComp = [...events, row(4, { kind: "correction", correctsEventId: "e2", detail: { type: "compensating-action", field: "note", value: "Fired the cue by hand" } })];
    expect(effectiveOccurrences(withComp).find((x) => x.occurrenceId === "o1")).toMatchObject({ actualEnd: "2026-10-26T10:05:00.000Z", corrected: false });
  });
});

describe("the four facts stay apart", () => {
  it("standby, go, response and observed are separate lists; no response is not 'not done'", () => {
    const ev = [row(1, { kind: "standby", programId: "a", department: "Audio" }), row(2, { kind: "arrival", programId: "a", occurrenceId: "o1" }), row(3, { kind: "response", programId: "a", department: "Audio" })];
    const f = cueFacts(ev, "a");
    expect([f.standby.length, f.go.length, f.responses.length, f.observed.length]).toEqual([1, 1, 1, 0]);
    expect(cueFacts(ev, "zzz")).toEqual({ standby: [], go: [], responses: [], observed: [] });
  });
});
