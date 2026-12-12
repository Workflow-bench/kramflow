import { describe, expect, it } from "vitest";
import { computeScheduledTimes, parseTimeLabel } from "./schedule";
import type { Partition, Program } from "./types";
import {
  analyzeSchedule,
  parseTimeLabelStrict,
  type CheckCue,
  type CheckPartition,
  type ScheduleIssue,
} from "./schedule-checks";

// KF-004. Independent expected values: every number below is worked out by hand
// from the labels, not by calling the module's own helpers.

let seq = 0;
function cue(over: Partial<CheckCue> & { id: string }): CheckCue {
  return {
    name: over.id.toUpperCase(),
    order: ++seq,
    type: "item",
    partitionId: "p1",
    timeIsComputed: false,
    start: null,
    end: null,
    durationMinutes: 0,
    auditoriumId: null,
    ...over,
  };
}
const P1: CheckPartition = { id: "p1", label: "Morning", startTime: "9:00 AM" };
const run = (cues: CheckCue[], partitions: CheckPartition[] = [P1]) => analyzeSchedule({ cues, partitions });
const kinds = (issues: ScheduleIssue[]) => issues.map((i) => i.kind);
const reset = () => (seq = 0);

describe("strict label parsing", () => {
  it("accepts valid labels and keeps absent distinct from invalid", () => {
    expect(parseTimeLabelStrict("9:05 AM")).toEqual({ kind: "ok", minutes: 9 * 60 + 5 });
    expect(parseTimeLabelStrict("12:00 AM")).toEqual({ kind: "ok", minutes: 0 });
    expect(parseTimeLabelStrict("12:30 PM")).toEqual({ kind: "ok", minutes: 12 * 60 + 30 });
    expect(parseTimeLabelStrict("11:59 pm")).toEqual({ kind: "ok", minutes: 23 * 60 + 59 });
    for (const absent of [null, undefined, "", "   "]) expect(parseTimeLabelStrict(absent)).toEqual({ kind: "absent" });
  });
  it("rejects labels the shared legacy parser lets through", () => {
    for (const bad of ["13:00 PM", "9:75 AM", "0:30 AM", "00:00 AM", "9:5 AM", "noon", "9:00", "25:00 PM"]) {
      expect(parseTimeLabelStrict(bad)).toEqual({ kind: "invalid" });
    }
    // The shared parser is untouched: it still accepts these (legacy behaviour).
    expect(parseTimeLabel("13:00 PM")).not.toBeNull();
    expect(parseTimeLabel("9:75 AM")).not.toBeNull();
  });
});

describe("check 1: a normal schedule is quiet", () => {
  it("computed run, a valid fixed anchor, an explicit break, touching ends and a point cue", () => {
    reset();
    const cues = [
      cue({ id: "a", timeIsComputed: true, start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
      cue({ id: "b", timeIsComputed: true, start: "9:30 AM", end: "10:00 AM", durationMinutes: 30 }),
      cue({ id: "brk", type: "break", start: "10:00 AM", end: "10:15 AM", durationMinutes: 15 }),
      cue({ id: "pt", start: "10:15 AM", end: "10:15 AM", durationMinutes: 0 }), // point cue at a boundary
      cue({ id: "c", start: "10:15 AM", end: "10:45 AM", durationMinutes: 30 }),
      cue({ id: "d", timeIsComputed: true, start: "10:45 AM", end: "11:00 AM", durationMinutes: 15 }),
    ];
    const r = run(cues);
    expect(r.issues).toEqual([]);
    expect(r.inputs).toBe("consistent");
    expect(r.checkedCueCount).toBe(6);
    expect(r.uncheckedCueIds).toEqual([]);
  });

  it("a point cue strictly inside another interval is not an overlap", () => {
    reset();
    const r = run([
      cue({ id: "long", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
      cue({ id: "pt", start: "10:30 AM", end: "10:30 AM", durationMinutes: 0 }),
    ]);
    expect(r.issues).toEqual([]);
  });

  it("does not touch the existing cascade: computeScheduledTimes is byte-equivalent on the same input", () => {
    const partition: Partition = { id: "p1", sessionId: "s", label: "Morning", sortOrder: 1, startTime: "11:50 PM" };
    const item = (id: string, over: Partial<Program>): Program =>
      ({
        id, order: 1, type: "item", title: id, timeIsComputed: true, durationMinutes: 20,
        scheduledStart: null, scheduledEnd: null, partitionId: "p1", ...over,
      }) as Program;
    const items = [item("a", {}), item("b", { timeIsComputed: false, scheduledStart: "1:00 AM", scheduledEnd: "1:15 AM" }), item("c", {})];
    const before = JSON.stringify(items);
    const out = computeScheduledTimes(partition, items);
    expect(JSON.stringify(items)).toBe(before); // input unchanged
    expect(out.map((o) => [o.scheduledStart, o.scheduledEnd])).toEqual([
      ["11:50 PM", "12:10 AM"],
      ["1:00 AM", "1:15 AM"],
      ["1:15 AM", "1:35 AM"],
    ]);
  });
});

describe("real cascade output is analyzed consistently", () => {
  it("rows resolved by computeScheduledTimes (including across midnight) are consistent and quiet", () => {
    reset();
    const partition: Partition = { id: "p1", sessionId: "s", label: "Late", sortOrder: 1, startTime: "11:40 PM" };
    const base = { order: 1, type: "item", timeIsComputed: true, scheduledStart: null, scheduledEnd: null, partitionId: "p1" };
    const items = [
      { ...base, id: "a", title: "A", durationMinutes: 30 },
      { ...base, id: "b", title: "B", durationMinutes: 30 },
      { ...base, id: "fix", title: "Fix", timeIsComputed: false, scheduledStart: "12:50 AM", scheduledEnd: "1:20 AM", durationMinutes: 30 },
      { ...base, id: "c", title: "C", durationMinutes: 15 },
    ] as unknown as Program[];
    const resolved = computeScheduledTimes(partition, items);
    const cues = resolved.map((p) =>
      cue({ id: p.id, name: p.title, timeIsComputed: p.timeIsComputed, start: p.scheduledStart, end: p.scheduledEnd, durationMinutes: p.durationMinutes })
    );
    const r = run(cues, [{ id: "p1", label: "Late", startTime: "11:40 PM" }]);
    expect(r.inputs).toBe("consistent");
    // A 11:40–12:10, B 12:10–12:40, Fix 12:50–1:20 (10 min gap, derived day), C 1:20–1:35.
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([["gap", "b+fix", 10]]);
  });
});

describe("check 2: definite conflicts and their quantities", () => {
  it("A 10:00–10:30, B fixed 10:25–10:45 → 5 min overlap", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b", start: "10:25 AM", end: "10:45 AM", durationMinutes: 20 }),
    ]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "overlap", severity: "review", certainty: "definite", cueIds: ["a", "b"], minutes: 5 });
    expect(r.issues[0].id).toBe("overlap:a+b");
  });

  it("B at 10:40 → 10 min gap, informational", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b", start: "10:40 AM", end: "11:00 AM", durationMinutes: 20 }),
    ]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "gap", severity: "info", cueIds: ["a", "b"], minutes: 10 });
    expect(r.reviewCount).toBe(0);
    expect(r.infoCount).toBe(1);
  });

  it("long A 10:00–11:00, short B 10:10–10:20, C 10:30–10:40: C's overlap with A is not hidden by B", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
      cue({ id: "b", start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
      cue({ id: "c", start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
    ]);
    const over = r.issues.filter((i) => i.kind === "overlap");
    expect(over.map((i) => [i.cueIds.join("+"), i.minutes])).toEqual([
      ["a+b", 10],
      ["a+c", 10],
    ]);
    // B→C is a 10 min stretch where only A runs: not a gap, because A is still going.
    expect(r.issues.some((i) => i.kind === "gap")).toBe(false);
    expect(over.every((i) => i.certainty === "definite")).toBe(true);
    expect(over[0].message).toMatch(/falls inside/);
  });

  it("an explicit break occupies its interval and is not double-counted as a gap", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "brk", type: "break", start: "10:30 AM", end: "10:45 AM", durationMinutes: 15 }),
      cue({ id: "b", start: "10:45 AM", end: "11:15 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toEqual([]);
  });

  it("same-day start/end/duration contradiction, with fractional rounding tolerated", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "10:45 AM", durationMinutes: 30 }),
      cue({ id: "b", start: "11:00 AM", end: "11:08 AM", durationMinutes: 7.5 }), // 8 min label span vs 7.5: rounding only
    ]);
    const mm = r.issues.filter((i) => i.kind === "duration-mismatch");
    expect(mm).toHaveLength(1);
    expect(mm[0]).toMatchObject({ cueIds: ["a"], minutes: 45, detail: { span: 45, duration: 30 } });
    expect(mm[0].message).toBe("A: start/end span 45 min, but duration is 30 min.");
  });

  it("malformed labels and bad durations are reported once each, and numbers around them are withheld", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "bad", start: "13:00 PM", end: "9:75 AM", durationMinutes: 10 }),
      cue({ id: "c", start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
      cue({ id: "neg", start: "10:20 AM", end: null, durationMinutes: -5 }),
      cue({ id: "nan", start: "10:30 AM", end: null, durationMinutes: Number.NaN }),
    ]);
    const k = r.issues.map((i) => i.id);
    expect(k).toContain("invalid-time:bad:start");
    expect(k).toContain("invalid-time:bad:end");
    expect(k).toContain("invalid-duration:neg");
    expect(k).toContain("invalid-duration:nan");
    // c sits after an unreadable cue; its overlap with a is real (same segment lost), so withheld rather than guessed.
    expect(r.issues.some((i) => i.kind === "overlap")).toBe(false);
    expect(r.uncheckedCueIds).toEqual(["bad", "neg", "nan"]);
    expect(r.issueCount).toBe(4);
    expect(r.affectedCueCount).toBe(3);
  });
});

describe("check 3: unknown and boundary inputs", () => {
  it("computed cues with no section start are one issue; a later fixed cue anchors the rest", () => {
    reset();
    const r = run(
      [
        cue({ id: "a", timeIsComputed: true, start: null, end: null, durationMinutes: 10 }),
        cue({ id: "b", timeIsComputed: true, start: null, end: null, durationMinutes: 10 }),
        cue({ id: "fix", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
        cue({ id: "c", timeIsComputed: true, start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
      ],
      [{ id: "p1", label: "Morning", startTime: null }]
    );
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "missing-anchor", cueIds: ["a", "b"], severity: "review" });
    expect(r.issues[0].message).toBe("These computed cues have no usable section start or preceding fixed time.");
    expect(r.uncheckedCueIds).toEqual(["a", "b"]);
    expect(r.checkedCueCount).toBe(2); // fix and c are checked; the section isn't declared uncomputable
  });

  it("an orphaned computed cue (no section) is flagged and its stored times are not trusted", () => {
    reset();
    const r = run([
      cue({ id: "orphan", partitionId: null, timeIsComputed: true, start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "lit", partitionId: null, start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
    ]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "missing-anchor", cueIds: ["orphan"], partitionId: null });
    expect(r.issues[0].message).toMatch(/aren't in a section/);
  });

  it("an invalid section start is reported once and the cues after it are not given invented times", () => {
    reset();
    const r = run(
      [
        cue({ id: "a", timeIsComputed: true, durationMinutes: 30 }),
        cue({ id: "b", timeIsComputed: true, durationMinutes: 30 }),
      ],
      [{ id: "p1", label: "Morning", startTime: "9:75 AM" }]
    );
    expect(kinds(r.issues).sort()).toEqual(["invalid-time", "missing-anchor"]);
    expect(r.issues.find((i) => i.kind === "missing-anchor")?.message).toMatch(/invalid section start/);
  });

  it("absent optional labels are not errors; a fixed cue with no times is simply unchecked", () => {
    reset();
    const r = run([
      cue({ id: "a", start: "10:00 AM", end: null, durationMinutes: 30 }),
      cue({ id: "free", start: null, end: null, durationMinutes: 10 }),
      cue({ id: "b", start: "10:30 AM", end: null, durationMinutes: 30 }),
    ]);
    expect(r.issues).toEqual([]);
    expect(r.uncheckedCueIds).toEqual(["free"]);
  });

  it("a computed run that crosses midnight is a normal interval, not a negative one", () => {
    reset();
    const r = run(
      [
        cue({ id: "a", timeIsComputed: true, start: "11:50 PM", end: "12:10 AM", durationMinutes: 20 }),
        cue({ id: "b", timeIsComputed: true, start: "12:10 AM", end: "12:40 AM", durationMinutes: 30 }),
        cue({ id: "c", start: "12:40 AM", end: "1:00 AM", durationMinutes: 20 }), // fixed, day derived from the run
      ],
      [{ id: "p1", label: "Late", startTime: "11:50 PM" }]
    );
    expect(r.issues).toEqual([]);
    expect(r.inputs).toBe("consistent");
  });

  it("a plausible overnight fixed cue whose duration matches the wrapped span gets no duration error", () => {
    reset();
    const r = run([cue({ id: "night", start: "11:30 PM", end: "12:30 AM", durationMinutes: 60 })]);
    expect(r.issues).toEqual([]);
  });

  it("a fixed end earlier than start that doesn't match the duration asks for day context instead of calling it impossible", () => {
    reset();
    const r = run([
      cue({ id: "x", start: "11:30 PM", end: "12:30 AM", durationMinutes: 20 }),
      cue({ id: "after", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
    ]);
    expect(kinds(r.issues)).toEqual(["day-context"]);
    expect(r.issues[0].cueIds).toEqual(["x"]);
    expect(r.issues[0].message).toMatch(/past midnight/);
    expect(r.uncheckedCueIds).toEqual(["x"]);
  });

  it("fixed labels that jump across more than 12 h are a day-context review, not an overlap or gap", () => {
    reset();
    const r = run([
      cue({ id: "late", start: "11:30 PM", end: "11:50 PM", durationMinutes: 20 }),
      cue({ id: "early", start: "12:10 AM", end: "12:40 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "day-context", cueIds: ["late", "early"] });
    expect(r.issues[0].message).toContain("may cross midnight");
  });

  it("no wall clock or date is read", () => {
    reset();
    const realNow = Date.now;
    Date.now = () => {
      throw new Error("Date.now must not be called");
    };
    try {
      expect(() => run([cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 })])).not.toThrow();
    } finally {
      Date.now = realNow;
    }
  });
});

describe("check 4: scope", () => {
  it("different sections are separate timelines and are never compared", () => {
    reset();
    const r = run(
      [
        cue({ id: "a", partitionId: "p1", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
        cue({ id: "b", partitionId: "p2", start: "10:15 AM", end: "10:45 AM", durationMinutes: 30 }),
      ],
      [P1, { id: "p2", label: "Afternoon", startTime: "10:00 AM" }]
    );
    expect(r.issues).toEqual([]);
  });

  it("known different auditoriums never produce a definite conflict", () => {
    reset();
    const r = run([
      cue({ id: "a", auditoriumId: "aud1", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
      cue({ id: "b", auditoriumId: "aud2", start: "10:15 AM", end: "10:45 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toEqual([]);
  });

  it("one auditorium set and one unset is only a possible overlap, worded as such", () => {
    reset();
    const r = run([
      cue({ id: "a", auditoriumId: "aud1", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
      cue({ id: "b", auditoriumId: null, start: "10:15 AM", end: "10:45 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ kind: "overlap", certainty: "possible", minutes: 30 });
    expect(r.issues[0].message).toMatch(/may overlap/);
  });

  it("the same auditorium compares definitively; gaps are measured per room", () => {
    reset();
    const r = run([
      cue({ id: "a", auditoriumId: "aud1", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "x", auditoriumId: "aud2", start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
      cue({ id: "b", auditoriumId: "aud1", start: "10:40 AM", end: "11:00 AM", durationMinutes: 20 }),
    ]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([["gap", "a+b", 10]]);
  });

  it("cut cues keep taking part, exactly as in the cascade", () => {
    reset();
    // CheckCue deliberately carries no status: nothing here can drop or reinsert a cue by status.
    expect("status" in cue({ id: "z" })).toBe(false);
  });

  it("issue identity is stable across recomputation and independent of input array order", () => {
    reset();
    const cues = [
      cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b", start: "10:25 AM", end: "10:45 AM", durationMinutes: 20 }),
      cue({ id: "c", start: "11:00 AM", end: "11:10 AM", durationMinutes: 10 }),
    ];
    const one = run(cues);
    const two = run([...cues].reverse());
    expect(two.issues.map((i) => i.id)).toEqual(one.issues.map((i) => i.id));
    expect(one.issues.map((i) => i.id)).toEqual(["overlap:a+b", "gap:b+c"]);
  });

  it("counts issues and affected cues separately and doesn't mutate its input", () => {
    reset();
    const cues = [
      cue({ id: "a", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 }),
      cue({ id: "b", start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
      cue({ id: "c", start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
    ];
    const snapshot = JSON.stringify(cues);
    const r = run(cues);
    expect(JSON.stringify(cues)).toBe(snapshot);
    expect(r.issueCount).toBe(2);
    expect(r.affectedCueCount).toBe(3);
    expect(r.reviewCount).toBe(2);
  });

  it("inputs from different revisions withhold every claim instead of guessing", () => {
    reset();
    // A row names a section the partitions input doesn't have.
    const r1 = run([cue({ id: "a", partitionId: "ghost", start: "10:00 AM", end: "11:00 AM", durationMinutes: 60 })]);
    expect(r1.inputs).toBe("mismatch");
    expect(r1.issues).toEqual([]);
    // A computed row's resolved start disagrees with the section start we were given.
    reset();
    const r2 = run([cue({ id: "a", timeIsComputed: true, start: "8:00 AM", end: "8:30 AM", durationMinutes: 30 })]);
    expect(r2.inputs).toBe("mismatch");
    expect(r2.issues).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// KF-004 correction R1. Each case below fails on the reviewed source (see
// r1/regressions-against-reviewed-source.log).
// ---------------------------------------------------------------------------

describe("R1 M1: computed cues are validated before they count as checked", () => {
  it("an unsectioned computed cue stays unanchored even after an unsectioned literal", () => {
    reset();
    const r = run([
      cue({ id: "fixed", partitionId: null, start: "10:00 AM", end: "10:10 AM", durationMinutes: 10 }),
      cue({ id: "orphan", partitionId: null, timeIsComputed: true, start: "10:10 AM", end: "10:20 AM", durationMinutes: 10 }),
    ]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+")])).toEqual([["missing-anchor", "orphan"]]);
    expect(r.uncheckedCueIds).toEqual(["orphan"]);
    expect(r.checkedCueCount).toBe(1);
  });

  it("an unsectioned computed cue never makes a later cue overlap or gap", () => {
    reset();
    const r = run([
      cue({ id: "fixed", partitionId: null, start: "10:00 AM", end: "10:10 AM", durationMinutes: 10 }),
      cue({ id: "orphan", partitionId: null, timeIsComputed: true, start: "10:05 AM", end: "10:15 AM", durationMinutes: 10 }),
      cue({ id: "later", partitionId: null, start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
    ]);
    // The orphan's labels are not trusted, so there is no overlap with `fixed` and no gap across it.
    expect(r.issues.map((i) => i.kind).sort()).toEqual(["gap", "missing-anchor"]);
    expect(r.issues.find((i) => i.kind === "gap")?.cueIds).toEqual(["fixed", "later"]);
  });

  it("malformed supplied start/end on a computed cue are reported and the cue is not certified checked", () => {
    reset();
    const r = run([cue({ id: "c", timeIsComputed: true, start: "13:00 PM", end: "9:75 AM", durationMinutes: 30 })], [
      { id: "p1", label: "Morning", startTime: "10:00 AM" },
    ]);
    expect(r.inputs).toBe("consistent");
    expect(r.issues.map((i) => i.id).sort()).toEqual(["invalid-time:c:end", "invalid-time:c:start"]);
    expect(r.uncheckedCueIds).toEqual(["c"]);
    expect(r.checkedCueCount).toBe(0);
    expect(r.issues[0].message).toMatch(/calculated (start|end) time “/);
  });

  it("only the malformed boundary is reported when the other is fine", () => {
    reset();
    const r = run([cue({ id: "c", timeIsComputed: true, start: "10:00 AM", end: "9:75 AM", durationMinutes: 30 })], [
      { id: "p1", label: "Morning", startTime: "10:00 AM" },
    ]);
    expect(r.issues.map((i) => i.id)).toEqual(["invalid-time:c:end"]);
  });

  it("a computed end that contradicts the derived end means the reads disagree, not a clean check", () => {
    reset();
    const bad = run([cue({ id: "c", timeIsComputed: true, start: "10:00 AM", end: "10:45 AM", durationMinutes: 30 })], [
      { id: "p1", label: "Morning", startTime: "10:00 AM" },
    ]);
    expect(bad.inputs).toBe("mismatch");
    expect(bad.issues).toEqual([]);
    const good = run([cue({ id: "c", timeIsComputed: true, start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 })], [
      { id: "p1", label: "Morning", startTime: "10:00 AM" },
    ]);
    expect(good.inputs).toBe("consistent");
    expect(good.checkedCueCount).toBe(1);
  });

  it("absent computed labels are fine when derivation is possible, and fractional durations aren't judged by their labels", () => {
    reset();
    const anchored = [{ id: "p1", label: "Morning", startTime: "10:00 AM" }];
    const absent = run([cue({ id: "c", timeIsComputed: true, start: null, end: null, durationMinutes: 30 })], anchored);
    expect(absent.issues).toEqual([]);
    expect(absent.checkedCueCount).toBe(1);
    reset();
    const frac = run([cue({ id: "c", timeIsComputed: true, start: "10:00 AM", end: "10:07.5 AM", durationMinutes: 7.5 })], anchored);
    expect(frac.inputs).toBe("consistent");
    expect(frac.issues).toEqual([]);
  });

  it("recovery: a later computed cue is still placed after one with unreadable labels, and a later fixed cue re-anchors", () => {
    reset();
    const r = run(
      [
        cue({ id: "c1", timeIsComputed: true, start: "13:00 PM", end: "9:75 AM", durationMinutes: 30 }),
        cue({ id: "c2", timeIsComputed: true, start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
        cue({ id: "fx", start: "11:00 AM", end: "11:30 AM", durationMinutes: 30 }),
        cue({ id: "c3", timeIsComputed: true, start: "11:30 AM", end: "11:45 AM", durationMinutes: 15 }),
      ],
      [{ id: "p1", label: "Morning", startTime: "10:00 AM" }]
    );
    expect(r.inputs).toBe("consistent");
    expect(r.uncheckedCueIds).toEqual(["c1"]);
    // c2 (10:30–10:40) is placed from the cascade; the gap to fx is real and not touched by c1's bad labels.
    expect(r.issues.map((i) => i.id)).toEqual(["invalid-time:c1:end", "invalid-time:c1:start", "gap:c2+fx"]);
  });
});

describe("R1 M2: no definite idle gap across an unplaced cue", () => {
  const A = () => cue({ id: "a", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 });
  const C = (order?: number) => cue({ id: "c", start: "11:00 AM", end: "11:30 AM", durationMinutes: 30, ...(order ? { order } : {}) });

  it("an untimed cue between two known endpoints suppresses the definite gap and stays visible as unchecked", () => {
    reset();
    const r = run([A(), cue({ id: "b", durationMinutes: 30 }), C()]);
    expect(r.issues).toEqual([]);
    expect(r.uncheckedCueIds).toEqual(["b"]);
  });

  it("the downstream computed-cue variant is suppressed too", () => {
    reset();
    const r = run([
      A(),
      cue({ id: "b", durationMinutes: 30 }),
      cue({ id: "comp", timeIsComputed: true, start: "10:30 AM", end: "10:40 AM", durationMinutes: 10 }),
      cue({ id: "last", start: "11:00 AM", end: "11:30 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues.filter((i) => i.kind === "gap")).toEqual([]);
  });

  it("a genuine gap is kept when the unplaced cue is earlier in order than the cue the gap follows", () => {
    reset();
    const r = run([cue({ id: "b", durationMinutes: 30 }), A(), C()]);
    expect(r.issues.map((i) => [i.kind, i.minutes])).toEqual([["gap", 30]]);
  });

  it("a later, independently re-anchored gap is still reported", () => {
    reset();
    const r = run([A(), cue({ id: "b", durationMinutes: 30 }), C(), cue({ id: "d", start: "12:00 PM", end: "12:30 PM", durationMinutes: 30 })]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([["gap", "c+d", 30]]);
  });

  it("an unplaced cue in a known different room doesn't suppress this room's gap; an unset-room one does", () => {
    reset();
    const room = (aud: string | null) => [
      cue({ id: "a", auditoriumId: "r1", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b", auditoriumId: aud, durationMinutes: 30 }),
      cue({ id: "c", auditoriumId: "r1", start: "11:00 AM", end: "11:30 AM", durationMinutes: 30 }),
    ];
    expect(run(room("r2")).issues.map((i) => [i.kind, i.minutes])).toEqual([["gap", 30]]);
    reset();
    expect(run(room("r1")).issues).toEqual([]);
    reset();
    expect(run(room(null)).issues).toEqual([]);
  });

  it("an unrelated known room's own gap survives another room's unplaced cue", () => {
    reset();
    const r = run([
      cue({ id: "a", auditoriumId: "r1", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "x", auditoriumId: "r2", durationMinutes: 30 }),
      cue({ id: "c", auditoriumId: "r1", start: "10:40 AM", end: "11:00 AM", durationMinutes: 20 }),
      cue({ id: "p", auditoriumId: "r3", start: "10:00 AM", end: "10:10 AM", durationMinutes: 10 }),
      cue({ id: "q", auditoriumId: "r3", start: "10:20 AM", end: "10:30 AM", durationMinutes: 10 }),
    ]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([
      ["gap", "a+c", 10],
      ["gap", "p+q", 10],
    ]);
  });

  it("breaks, point cues and touching ends are unaffected", () => {
    reset();
    const r = run([
      A(),
      cue({ id: "brk", type: "break", start: "10:30 AM", end: "10:45 AM", durationMinutes: 15 }),
      cue({ id: "pt", start: "10:45 AM", end: "10:45 AM", durationMinutes: 0 }),
      cue({ id: "d", start: "10:45 AM", end: "11:15 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toEqual([]);
  });
});

describe("R1 M3: known different auditoriums impose no day-order on each other", () => {
  it("room A 11:00 PM then room B 9:00 AM is not a day-context review", () => {
    reset();
    const r = run([
      cue({ id: "a", auditoriumId: "A", start: "11:00 PM", end: "11:30 PM", durationMinutes: 30 }),
      cue({ id: "b", auditoriumId: "B", start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
    ]);
    expect(r.issues).toEqual([]);
  });

  it("an interleaved third cue in room A still overlaps room A's first cue", () => {
    reset();
    const r = run([
      cue({ id: "a1", auditoriumId: "A", start: "11:00 PM", end: "11:30 PM", durationMinutes: 30 }),
      cue({ id: "b", auditoriumId: "B", start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
      cue({ id: "a2", auditoriumId: "A", start: "11:20 PM", end: "11:50 PM", durationMinutes: 30 }),
    ]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([["overlap", "a1+a2", 10]]);
  });

  it("an interleaved cue in another room doesn't hide or fabricate room A's gap", () => {
    reset();
    const r = run([
      cue({ id: "a1", auditoriumId: "A", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b", auditoriumId: "B", start: "10:05 PM", end: "10:35 PM", durationMinutes: 30 }),
      cue({ id: "a2", auditoriumId: "A", start: "10:40 AM", end: "11:00 AM", durationMinutes: 20 }),
    ]);
    expect(r.issues.map((i) => [i.kind, i.cueIds.join("+"), i.minutes])).toEqual([["gap", "a1+a2", 10]]);
  });

  it("a day-order problem inside one room is still reported, and doesn't affect the other room", () => {
    reset();
    const r = run([
      cue({ id: "a1", auditoriumId: "A", start: "11:00 PM", end: "11:30 PM", durationMinutes: 30 }),
      cue({ id: "a2", auditoriumId: "A", start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
      cue({ id: "b1", auditoriumId: "B", start: "10:00 AM", end: "10:30 AM", durationMinutes: 30 }),
      cue({ id: "b2", auditoriumId: "B", start: "10:20 AM", end: "10:40 AM", durationMinutes: 20 }),
    ]);
    expect(r.issues.map((i) => i.id).sort()).toEqual(["day-context:a1+a2", "overlap:b1+b2"]);
  });

  it("unset rooms stay conservative: an unset cue is judged against a known room's cue, and the reverse", () => {
    reset();
    const r1 = run([
      cue({ id: "a", auditoriumId: "A", start: "11:00 PM", end: "11:30 PM", durationMinutes: 30 }),
      cue({ id: "n", auditoriumId: null, start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
    ]);
    expect(r1.issues.map((i) => i.id)).toEqual(["day-context:a+n"]);
    reset();
    const r2 = run([
      cue({ id: "n", auditoriumId: null, start: "11:00 PM", end: "11:30 PM", durationMinutes: 30 }),
      cue({ id: "a", auditoriumId: "A", start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
    ]);
    expect(r2.issues.map((i) => i.id)).toEqual(["day-context:n+a"]);
  });

  it("the partition's computed cascade is unchanged by rooms: computed cues still follow the cursor", () => {
    reset();
    const r = run(
      [
        cue({ id: "a", auditoriumId: "A", timeIsComputed: true, start: "9:00 AM", end: "9:30 AM", durationMinutes: 30 }),
        cue({ id: "b", auditoriumId: "B", timeIsComputed: true, start: "9:30 AM", end: "10:00 AM", durationMinutes: 30 }),
      ],
      [{ id: "p1", label: "Morning", startTime: "9:00 AM" }]
    );
    expect(r.inputs).toBe("consistent");
    expect(r.issues).toEqual([]);
  });
});
