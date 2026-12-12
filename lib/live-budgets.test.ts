import { beforeEach, describe, expect, it } from "vitest";
import { BUDGETS, DESIGN_VALUES, percentile, recordSample, resetSamples, summarize, summarizeAll } from "./live-budgets";

describe("live performance budgets", () => {
  beforeEach(resetSamples);
  it("percentiles are nearest-rank; no data is null", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([10], 95)).toBe(10);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
    expect(percentile([5, 1, 9, 3], 50)).toBe(3);
  });
  it("with no samples a budget says NO DATA, never 'within'", () => {
    expect(summarizeAll().every((s) => s.state === "no-data")).toBe(true);
  });
  it("judges the 95th percentile against the proposed budget, and says over when it is", () => {
    for (let i = 0; i < 100; i++) recordSample("command-acceptance", i < 95 ? 200 : 4000);
    expect(summarize("command-acceptance")).toMatchObject({ n: 100, p50: 200, p95: 200, state: "within" });
    recordSample("command-acceptance", 5000);
    for (let i = 0; i < 20; i++) recordSample("command-acceptance", 5000);
    expect(summarize("command-acceptance").state).toBe("over");
  });
  it("broken measurements (negative, NaN) are dropped, and the window is bounded", () => {
    recordSample("observer-delay", -5);
    recordSample("observer-delay", Number.NaN);
    expect(summarize("observer-delay").n).toBe(0);
    for (let i = 0; i < 500; i++) recordSample("observer-delay", 10);
    expect(summarize("observer-delay").n).toBe(200);
  });
  it("every budget is labelled PROPOSED with nobody having agreed it, and detection time is stated as an unmeasured design value", () => {
    expect(BUDGETS.every((b) => b.basis === "proposed" && b.agreedBy === null)).toBe(true);
    expect(DESIGN_VALUES.join(" ")).toMatch(/not measured/);
  });
});
