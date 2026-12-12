// Inventory KF-096 / KF-097 / KF-099: the words for time, in ONE place.
//
// ONE SIGN CONVENTION, everywhere (rows, the live panel, header clocks, reports, exports):
//   positive = LATER or LONGER than the baseline   (late, behind schedule, over)
//   negative = EARLIER or SHORTER than the baseline (early, ahead of schedule, under)
// Which word is used depends on what is measured: a clock time says late/early, running against the schedule says
// behind/ahead, a duration says over/under. The sign never flips between them.

export type VarianceKind = "clock" | "schedule" | "duration";

const WORDS: Record<VarianceKind, { pos: string; neg: string; zero: string }> = {
  clock: { pos: "late", neg: "early", zero: "on time" },
  schedule: { pos: "behind schedule", neg: "ahead of schedule", zero: "on schedule" },
  duration: { pos: "over", neg: "under", zero: "as planned" },
};

export function varianceWord(minutes: number, kind: VarianceKind): string {
  const w = WORDS[kind];
  return minutes > 0 ? w.pos : minutes < 0 ? w.neg : w.zero;
}

/** "+12m behind schedule", "-4m early", "On time". The sign is always written, so the number alone is never ambiguous. */
export function describeVariance(minutes: number, kind: VarianceKind): string {
  if (minutes === 0) return capitalise(WORDS[kind].zero);
  return `${minutes > 0 ? "+" : "-"}${Math.abs(minutes)}m ${varianceWord(minutes, kind)}`;
}

export const VARIANCE_LEGEND = "+ means later or longer than planned; - means earlier or shorter.";

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---- Baselines (KF-096): which plan a number is measured against ----------------------------------------------------
export type TimeBaseline = "planned" | "issued" | "predicted" | "actual";
export const BASELINE_LABEL: Record<TimeBaseline, string> = {
  planned: "Planned (the current draft)",
  issued: "Issued (the approved version)",
  predicted: "Predicted (if the current pace holds)",
  actual: "Actual (what was recorded)",
};

/** What the planned times on screen are measured against, in words. Execution never overwrites intent: the plan keeps its own times. */
export function describeTimingBasis(basis: { kind: "issue"; versionNumber: number } | { kind: "draft" } | null): string {
  if (!basis) return "Planned times come from the current draft. Actual times are recorded separately and never change the plan.";
  return basis.kind === "issue"
    ? `Planned times follow issued version ${basis.versionNumber}. Actual times are recorded separately and never change it.`
    : "Planned times come from an unissued draft. Actual times are recorded separately and never change the plan.";
}

// ---- Hold and resume (KF-099) ---------------------------------------------------------------------------------------
export const HOLD_RULES = [
  "Hold freezes the countdown of the live cue. Its remaining time stops where it is.",
  "The wall clock does not stop: the projected finish moves later for as long as the hold lasts.",
  "Nothing advances by itself. Hold does not move to the next cue, and reaching zero never does either (only Next does).",
  "Resume continues the same cue with the time it had left. The time spent on hold is not counted as that cue running over.",
] as const;
export const HOLD_SUMMARY = "Hold freezes this cue's countdown; the clock keeps running, so the projected finish moves later. Nothing advances on its own.";
