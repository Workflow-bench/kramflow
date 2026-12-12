import { describe, expect, it } from "vitest";
import { sectionRollup } from "./section-rollup";

describe("section rollup", () => {
  it("counts cues and sums planned minutes", () => {
    expect(sectionRollup([{ duration: 10 }, { duration: 50 }, { duration: 20 }])).toMatchObject({ cues: 3, minutes: 80, label: "3 cues · 1h 20m" });
  });
  it("a cut cue is counted but its length is not, and the label says so", () => {
    expect(sectionRollup([{ duration: 10 }, { duration: 30, status: "cut" }]).label).toBe("2 cues · 10m (1 cut)");
  });
  it("singular, empty and bad durations are handled", () => {
    expect(sectionRollup([{ duration: 5 }]).label).toBe("1 cue · 5m");
    expect(sectionRollup([]).label).toBe("0 cues · 0m");
    expect(sectionRollup([{ duration: -4 }, { duration: Number.NaN }]).minutes).toBe(0);
  });
});
