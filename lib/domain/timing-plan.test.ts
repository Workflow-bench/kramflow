import { describe, expect, it } from "vitest";
import { backTime, explainDuration, onAirEnvelope, rollup, type TItem } from "./timing-plan";

const it_ = (id: string, minutes: number, rule: TItem["rule"] = {}, status = "confirmed"): TItem => ({ id, name: id, minutes, status, rule });

describe("rollup (KF-108, 109, 110, 111)", () => {
  it("sums on-air cues and ignores cut ones", () => {
    const r = rollup([it_("a", 10), it_("b", 20), it_("c", 99, {}, "cut")]);
    expect(r).toMatchObject({ onAir: 30, runMinutes: 30, notDoubleCounted: 0 });
  });
  it("a child cue counts inside its parent, never on top; the larger of parent and parts is counted and a disagreement is said", () => {
    const r = rollup([it_("p", 10), it_("k1", 6, { parentCueId: "p" }), it_("k2", 6, { parentCueId: "p" })]);
    expect(r.onAir).toBe(12);
    expect(r.notDoubleCounted).toBe(12);
    expect(r.warnings[0]).toContain("its parts add up to 12 min");
    expect(rollup([it_("p", 12), it_("k1", 6, { parentCueId: "p" }), it_("k2", 6, { parentCueId: "p" })]).warnings).toEqual([]);
  });
  it("a child of a missing parent is counted on its own, with a warning", () => {
    const r = rollup([it_("k", 5, { parentCueId: "gone" })]);
    expect(r.onAir).toBe(5);
    expect(r.warnings[0]).toContain("no longer exists");
  });
  it("parallel cues count their longest member once", () => {
    const r = rollup([it_("a", 10, { parallelGroup: "stage-left" }), it_("b", 25, { parallelGroup: "stage-left" }), it_("c", 5)]);
    expect(r.onAir).toBe(30);
    expect(r.notDoubleCounted).toBe(10);
  });
  it("pre-show and optional are shown but not folded into the run; off-air breaks are", () => {
    const r = rollup([it_("doors", 30, { role: "pre_show" }), it_("main", 60), it_("bonus", 15, { role: "optional" }), it_("brk", 10, { role: "off_air" })]);
    expect(r).toMatchObject({ onAir: 60, preShow: 30, optional: 15, offAir: 10, runMinutes: 70 });
  });
});

describe("on-air envelope (KF-111)", () => {
  it("spans first on-air start to last on-air end; pre-show sits outside; unplaced cues are named", () => {
    const items = [it_("doors", 30, { role: "pre_show" }), it_("a", 60), it_("b", 30), it_("x", 10)];
    const { envelope, unplaced } = onAirEnvelope(items, { doors: 8 * 60, a: 9 * 60, b: 10 * 60, x: null });
    expect(envelope).toMatchObject({ start: 540, end: 630, minutes: 90, label: "On air 09:00 to 10:30" });
    expect(unplaced).toEqual(["x"]);
  });
  it("says when it runs past midnight and returns null with nothing placed", () => {
    expect(onAirEnvelope([it_("a", 120)], { a: 23 * 60 }).envelope?.label).toBe("On air 23:00 to 01:00 (next day)");
    expect(onAirEnvelope([it_("a", 10)], { a: null }).envelope).toBeNull();
  });
});

describe("explainDuration (KF-107)", () => {
  it("says where a length comes from", () => {
    expect(explainDuration(it_("a", 0), {}).source).toBe("missing");
    expect(explainDuration(it_("a", 20), { startEnd: { start: 600, end: 620 } }).source).toBe("from-start-end");
    expect(explainDuration(it_("a", 12), { scriptEstimateMinutes: 12.2 }).text).toContain("estimate, not a measurement");
    expect(explainDuration(it_("a", 12), {}).text).toBe("12 min typed by a person.");
    expect(explainDuration(it_("p", 10), { parts: [it_("k", 6), it_("l", 6)] }).text).toContain("add up to 12");
    expect(explainDuration(it_("a", 12, { minMinutes: 10, maxMinutes: 15 }), {}).text).toContain("Allowed 10–15 min");
  });
});

describe("backTime (KF-106)", () => {
  const items = [{ ...it_("a", 30), fixedStart: 540 }, it_("b", 30), it_("c", 30)];
  it("works backward from the end, each cue ending where the next begins", () => {
    const r = backTime(items, 11 * 60);
    expect(r.plan.map((p) => [p.id, p.start, p.end])).toEqual([["a", 570, 600], ["b", 600, 630], ["c", 630, 660]]);
  });
  it("reports a fixed start that the arithmetic misses, by how much, and moves nothing", () => {
    const r = backTime(items, 11 * 60);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("must start at 540");
    expect(r.problems[0]).toContain("late by 30 min");
  });
  it("an earliest-start constraint is enforced; optional and child cues are left out; a cue with no length is flagged", () => {
    const r = backTime([it_("a", 60), it_("opt", 30, { role: "optional" }), it_("k", 5, { parentCueId: "a" }), it_("z", 0)], 600, { earliestStart: 560 });
    expect(r.plan.map((p) => p.id)).toEqual(["a", "z"]);
    expect(r.startsAt).toBe(540);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("20 min before the earliest allowed start");
    expect(r.problems.join(" ")).toContain("has no length");
  });
  it("is ok when everything lines up", () => {
    expect(backTime([{ ...it_("a", 30), fixedStart: 570 }, it_("b", 30)], 630).ok).toBe(true);
  });
});
