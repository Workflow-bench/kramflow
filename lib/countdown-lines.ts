import { formatClock } from "@/lib/display-engine/use-display-timer";

/**
 * The lines an operator countdown is drawn on. It is always one line, the same hours, minutes and seconds the clock has always
 * shown: `mm:ss` below an hour, `h:mm:ss` from an hour, and hours without an upper limit (100 hours reads `100:00:00`). "+" marks
 * overtime. A day-based form (`4d` over `04:00:00`) was proposed for runs left live for days; it is not approved and is not used.
 * The result stays an array so the layout code that sizes by the widest line is unchanged.
 */
export function countdownLines(remainingSeconds: number, isOverrun: boolean): string[] {
  return [(isOverrun ? "+" : "") + formatClock(Math.abs(remainingSeconds))];
}

// Generous advance widths in em for tabular figures, covering Inter and the fallback faces.
const advance = (c: string) => (c === ":" ? 0.34 : c === "+" ? 0.72 : 0.66);

/** Width of the widest line, in em. */
export const countdownEms = (lines: string[]) => Math.max(...lines.map((line) => [...line].reduce((sum, c) => sum + advance(c), 0)));
