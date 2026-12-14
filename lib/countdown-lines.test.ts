import { describe, expect, it } from "vitest";
import { countdownEms, countdownLines } from "@/lib/countdown-lines";

describe("countdownLines", () => {
  it("is the usual clock on one line below 100 hours, with + for overtime only", () => {
    expect(countdownLines(504, false)).toEqual(["08:24"]);
    expect(countdownLines(-504, true)).toEqual(["+08:24"]);
    expect(countdownLines(3723, false)).toEqual(["1:02:03"]);
    expect(countdownLines(-359_999, true)).toEqual(["+99:59:59"]);
    expect(countdownLines(0, false)).toEqual(["00:00"]);
  });
  it("moves whole days to their own line from 100 hours, keeping the sign with the days", () => {
    expect(countdownLines(360_000, false)).toEqual(["4d", "04:00:00"]);
    expect(countdownLines(-4_181_492, true)).toEqual(["+48d", "09:31:32"]);
    expect(countdownLines(-86_400 * 1000, true)).toEqual(["+1000d", "00:00:00"]);
  });
  it("sizes by the widest line", () => {
    expect(countdownEms(["+48d", "09:31:32"])).toBeCloseTo(6 * 0.66 + 2 * 0.34);
  });
<<<<<<< HEAD
=======
  it("loses nothing: every line set adds back to the whole seconds, either side of the boundary and of each day", () => {
    const seconds = (lines: string[]) => {
      const days = lines.length === 2 ? Number(lines[0].replace(/[+d]/g, "")) : 0;
      return lines[lines.length - 1].replace("+", "").split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + days * 86_400;
    };
    for (const total of [0, 59, 60, 3599, 3600, 86_399, 86_400, 359_999, 360_000, 360_001, 431_999, 432_000, 864_000 - 1, 4_181_492]) {
      for (const overrun of [false, true]) {
        const lines = countdownLines(overrun ? -total : total, overrun);
        expect(seconds(lines), `${total}`).toBe(total);
        expect(lines[0].startsWith("+"), `${total}`).toBe(overrun);
        expect(lines).toHaveLength(total < 360_000 ? 1 : 2);
      }
    }
  });
>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346
});
