import { formatClock } from "@/lib/display-engine/use-display-timer";

/**
 * The lines an operator countdown is drawn on. Each line is one unbreakable figure. Up to 99 hours it is the usual clock on one
 * line; from 100 hours (a run left live for days) it becomes days on one line and hours, minutes and seconds on the next, so no
 * number is ever split to make it fit. "+" marks overtime, as before.
 */
export function countdownLines(remainingSeconds: number, isOverrun: boolean): string[] {
  const sign = isOverrun ? "+" : "";
  const total = Math.abs(remainingSeconds);
  if (total < 100 * 3600) return [sign + formatClock(total)];
  const rest = total % 86_400;
  const two = (n: number) => String(n).padStart(2, "0");
  return [`${sign}${Math.floor(total / 86_400)}d`, `${two(Math.floor(rest / 3600))}:${two(Math.floor((rest % 3600) / 60))}:${two(rest % 60)}`];
}

// Generous advance widths in em for tabular figures, covering Inter and the fallback faces.
const advance = (c: string) => (c === ":" ? 0.34 : c === "+" ? 0.72 : 0.66);

/** Width of the widest line, in em. */
export const countdownEms = (lines: string[]) => Math.max(...lines.map((line) => [...line].reduce((sum, c) => sum + advance(c), 0)));
