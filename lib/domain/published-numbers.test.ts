import { describe, expect, it } from "vitest";
import { isTaken, planPublishing, validatePublished } from "./published-numbers";

const c = (id: string, sort_order: number, published_number: string | null = null) => ({ id, sort_order, published_number });
describe("planPublishing", () => {
  it("numbers unnumbered cues in plan order from 1", () => {
    expect(planPublishing([c("b", 2), c("a", 1)])).toEqual([{ id: "a", number: "1" }, { id: "b", number: "2" }]);
  });
  it("leaves issued numbers alone and continues after the highest, however the plan is ordered now", () => {
    const out = planPublishing([c("a", 3, "1"), c("b", 1, "2"), c("n", 2, null)]);
    expect(out).toEqual([{ id: "n", number: "3" }]);
  });
  it("never reuses a retired number", () => {
    expect(planPublishing([c("a", 1, "1"), c("n", 2)], ["2", "5"])).toEqual([{ id: "n", number: "6" }]);
  });
  it("reads a lettered number by its numeric part", () => {
    expect(planPublishing([c("a", 1, "12A"), c("n", 2)])).toEqual([{ id: "n", number: "13" }]);
  });
  it("is stable: running it again assigns nothing", () => {
    const first = planPublishing([c("a", 1), c("b", 2)]);
    const applied = [c("a", 1, first[0].number), c("b", 2, first[1].number)];
    expect(planPublishing(applied)).toEqual([]);
  });
});
describe("validation", () => {
  it("accepts 1-20 characters and rejects blanks, long text and control characters", () => {
    expect(validatePublished(" 12A ")).toEqual({ ok: true, value: "12A" });
    for (const bad of ["", "   ", "x".repeat(21), "a\u0000b", 12 as unknown as string]) expect(validatePublished(bad).ok).toBe(false);
  });
  it("detects a taken number, ignoring case and the cue itself", () => {
    const cues = [c("a", 1, "12A")];
    expect(isTaken(cues, "12a")).toBe(true);
    expect(isTaken(cues, "12a", "a")).toBe(false);
  });
});
