import type { Capability } from "@/lib/domain/capabilities";

// Inventory KF-105 / KF-136 / KF-137 / KF-138: every high-impact live transition, defined once. Which button does what, whether it
// is NAVIGATION (moves where the show is) or EXECUTION (instructs the next thing to run), what extra the person must give, and
// what it does to the projected times. The Run screen, the keyboard handler and the server all follow this table; a test checks
// it against the server's own action and capability table so the two cannot drift.
//
// POLICY (KF-138): the routine path, Go (Next) / Previous / Hold / Resume, never opens a dialog. It is protected by the lease,
// the expected-state check and, for the keyboard, by arming. Extra confirmation is reserved for what is consequential or unusual:
// Start (shows the preflight), End, Cut (removes a cue from the plan), Jump (moves more than one cue), and takeover.

export type TransitionId = "go" | "previous" | "jump" | "hold" | "resume" | "skip" | "cut" | "end" | "start";
export type TransitionKind = "execution" | "navigation";
export type Confirmation = "none" | "confirm" | "reason" | "confirm+reason";

export interface Transition {
  id: TransitionId;
  label: string;
  kind: TransitionKind;
  routine: boolean;
  confirmation: Confirmation;
  /** The server action this sends. */
  action: string;
  capability: Capability;
  /** May the armed keyboard fire it? Only routine transitions can ever be keyboard-driven. */
  keyboard: string | null;
  /** What it does, in the words shown to the person. */
  does: string;
  /** What it does to the projected finish and to recorded times. */
  recalculation: string;
}

export const TRANSITIONS: Record<TransitionId, Transition> = {
  go: {
    id: "go", label: "Next cue (Go)", kind: "execution", routine: true, confirmation: "none", action: "next", capability: "live.call", keyboard: "ArrowRight",
    does: "Ends the live cue and puts the next one live. This is the Go.",
    recalculation: "The cue left gets its actual end; the next gets its actual start. The projection follows real elapsed time.",
  },
  previous: {
    id: "previous", label: "Previous", kind: "navigation", routine: true, confirmation: "none", action: "previous", capability: "live.call", keyboard: "ArrowLeft",
    does: "Goes back one cue. The cue you leave gets no end time; the cue you land on starts again as a repeat.",
    recalculation: "A replay pauses the projected finish until the show moves forward past where it had reached.",
  },
  jump: {
    id: "jump", label: "Jump", kind: "navigation", routine: false, confirmation: "confirm", action: "jumpTo", capability: "live.control", keyboard: null,
    does: "Moves the show to any cue. Cues passed going forward are logged as not performed.",
    recalculation: "Cues passed over are not counted in the remaining time; cues already performed are not counted twice.",
  },
  hold: {
    id: "hold", label: "Hold", kind: "execution", routine: true, confirmation: "none", action: "togglePause", capability: "live.call", keyboard: "h",
    does: "Freezes the live cue's countdown. Nothing advances by itself.",
    recalculation: "Remaining time freezes; the clock keeps running, so the projected finish moves later until Resume.",
  },
  resume: {
    id: "resume", label: "Resume", kind: "execution", routine: true, confirmation: "none", action: "togglePause", capability: "live.call", keyboard: "h",
    does: "Continues the live cue with the time it had left.",
    recalculation: "The time on hold is not counted as the cue running over.",
  },
  skip: {
    id: "skip", label: "Skip next cue", kind: "execution", routine: false, confirmation: "reason", action: "skipCue", capability: "live.control", keyboard: null,
    does: "The next cue is not performed in this run. The show moves past it. The plan is not changed.",
    recalculation: "The skipped cue gets no actual time and its planned minutes leave the remaining time.",
  },
  cut: {
    id: "cut", label: "Cut next cue", kind: "execution", routine: false, confirmation: "confirm+reason", action: "cutCue", capability: "live.control", keyboard: null,
    does: "Skips the next cue AND cancels it in the plan with your reason. It stays in the plan, marked cut, and can be reinstated.",
    recalculation: "Same as Skip, and the plan's own times no longer count the cut cue.",
  },
  end: {
    id: "end", label: "End show", kind: "execution", routine: false, confirmation: "confirm", action: "finish", capability: "live.control", keyboard: null,
    does: "Marks the session finished on every display. You can still use Previous to go back.",
    recalculation: "The live cue gets its actual end. No projection after the show has ended.",
  },
  start: {
    id: "start", label: "Start", kind: "execution", routine: false, confirmation: "confirm", action: "start", capability: "live.control", keyboard: null,
    does: "Puts the first cue live on every connected display, after a check of what the app can see.",
    recalculation: "Begins recording actual times for this run.",
  },
};

/** The one place that decides whether a press opens a dialog. `unusual` marks the cases a routine transition becomes risky. */
export function confirmationFor(id: TransitionId, ctx: { jumpDistance?: number } = {}): Confirmation {
  const t = TRANSITIONS[id];
  if (id === "jump") return (ctx.jumpDistance ?? 99) > 1 ? "confirm" : "none"; // a one-cue move is just Next/Previous
  return t.confirmation;
}

export const KEYBOARD_ARM_RULES = [
  "Keys are OFF until you arm them. Press the Keys button (or A) to arm.",
  "Armed, Right arrow is Go, Left arrow is Previous and H is Hold or Resume.",
  "They disarm by themselves when you lose control, leave this window, open a dialog, or are read-only.",
  "Skip, Cut, Jump, End and Start never have a key.",
] as const;

/** Is the keyboard allowed to drive the show right now? Everything must hold; any one failing disarms. */
export function keysActive(s: { armed: boolean; holdsControl: boolean; canCall: boolean; dialogOpen: boolean; windowFocused: boolean; live: boolean }): boolean {
  return s.armed && s.holdsControl && s.canCall && !s.dialogOpen && s.windowFocused && s.live;
}
