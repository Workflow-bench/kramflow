import { describe, expect, it } from "vitest";
import { countdownEms, countdownLines } from "@/lib/countdown-lines";
import { formatClock } from "@/lib/display-engine/use-display-timer";

describe("countdownLines", () => {
  it("is the usual clock on one line, with + for overtime only", () => {
    expect(countdownLines(504, false)).toEqual(["08:24"]);
    expect(countdownLines(-504, true)).toEqual(["+08:24"]);
    expect(countdownLines(3723, false)).toEqual(["1:02:03"]);
    expect(countdownLines(0, false)).toEqual(["00:00"]);
  });
  it("keeps hours, minutes and seconds around 99, 100 and larger hour values, with no day form", () => {
    expect(countdownLines(99 * 3600, false)).toEqual(["99:00:00"]);
    expect(countdownLines(359_999, false)).toEqual(["99:59:59"]);
    expect(countdownLines(-359_999, true)).toEqual(["+99:59:59"]);
    expect(countdownLines(360_000, false)).toEqual(["100:00:00"]);
    expect(countdownLines(-360_000, true)).toEqual(["+100:00:00"]);
    expect(countdownLines(360_001, false)).toEqual(["100:00:01"]);
    expect(countdownLines(-4_181_492, true)).toEqual(["+1161:31:32"]);
    expect(countdownLines(-86_400 * 1000, true)).toEqual(["+24000:00:00"]);
    expect(countdownLines(86_400 * 4, false)).toEqual(["96:00:00"]);
  });
  it("never produces a day marker or a second line", () => {
    for (const total of [0, 59, 3599, 3600, 86_399, 86_400, 359_999, 360_000, 4_181_492, 86_400_000]) {
      for (const overrun of [false, true]) {
        const lines = countdownLines(overrun ? -total : total, overrun);
        expect(lines, `${total}`).toHaveLength(1);
        expect(lines[0], `${total}`).not.toMatch(/d/);
      }
    }
  });
  it("is exactly the prior representation: the clock label with the overtime sign", () => {
    for (const total of [0, 1, 59, 60, 3599, 3600, 3723, 86_399, 86_400, 359_999, 360_000, 4_181_492]) {
      expect(countdownLines(total, false)[0]).toBe(formatClock(total));
      expect(countdownLines(-total, true)[0]).toBe("+" + formatClock(total));
    }
  });
  it("sizes by the widest line", () => {
    expect(countdownEms(["+100:00:00"])).toBeCloseTo(0.72 + 7 * 0.66 + 2 * 0.34);
  });
  it("loses nothing: the line adds back to the whole seconds, either side of every boundary", () => {
    const seconds = (line: string) => line.replace("+", "").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
    for (const total of [0, 59, 60, 3599, 3600, 86_399, 86_400, 359_999, 360_000, 360_001, 431_999, 432_000, 4_181_492]) {
      for (const overrun of [false, true]) {
        const [line] = countdownLines(overrun ? -total : total, overrun);
        expect(seconds(line), `${total}`).toBe(total);
        expect(line.startsWith("+"), `${total}`).toBe(overrun);
      }
    }
  });
});
