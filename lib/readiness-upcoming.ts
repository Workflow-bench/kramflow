// KF-166: upcoming needs by TIME as well as by cue order. A display filter over the one readiness derivation: it never creates a status, a
// scheduler or a Start blocker, and it never changes what Go does. Times are read on the SERVER's clock (the caller passes `nowMs` already
// corrected by the last server read) in the event's time zone, using the shared wall-clock helpers.
//
// What it will and will not claim:
//  - Cue times are wall-clock labels with no date (lib/schedule.ts). They are placed only for the show that is ON AIR (or about to start), anchored to the
//    current cue (or the first cue before the show starts), and rolled across midnight in cue order. Other shows are NOT placed in time: nothing says which
//    day they are on, so they are reported as not placed rather than guessed.
//  - A cue with no usable start time is "not placed" and stays in the order-based view.
//  - When the show runs late or early its upcoming cues are shifted by the measured drift of the current cue; when no actual start is recorded yet the
//    comparison is against the planned clock and says so. On Hold the shift keeps growing, so the list says the times are provisional.
//  - When the clock reading is old or cannot be trusted, no time window is shown at all, and the limitation says why. The order-based view remains.
import { minuteOfDayIn, wrapDeltaMinutes } from "@/lib/time-boundaries";
import { parseTimeLabel } from "@/lib/schedule";
import type { Blocker } from "@/lib/domain/requirements";
import type { CueMeta } from "@/lib/domain/cue-fingerprint";

/** Proposed default for the DISPLAY window. It is not an agreed operational readiness policy (owner decision pending); the person can change it. */
export const DEFAULT_UPCOMING_MINUTES = 10;
export const UPCOMING_CHOICES = [5, 10, 15, 30, 60] as const;
/** A server clock reading older than this is not trusted to place cues in time. */
export const MAX_CLOCK_AGE_MS = 90_000;

export interface UpcomingInput {
  /** Server time now (device time plus the offset from the last server read). */
  nowMs: number;
  tz?: string;
  windowMinutes: number;
  /** How old the server clock reading is. null = unknown. */
  clockAgeMs: number | null;
  /** The show is on Hold. */
  paused: boolean;
  /** Minutes the current cue started after (+) or before (-) its plan, when an actual start is recorded. */
  driftMinutes: number | null;
}
export interface LiveShow {
  showId: string | null;
  currentOrder: number | null;
  /** Cue ids of the show on air, in order, with the data needed to place them. */
  cues: readonly Pick<CueMeta, "id" | "order" | "start">[];
}

export interface Placed { blocker: Blocker; /** Minutes until it starts (negative = already due). */ dueInMinutes: number; }
export interface Upcoming {
  windowMinutes: number;
  /** Due within the window and not already in the current/next-two group. */
  soon: Placed[];
  /** Planned start has passed but the show has not reached the cue. */
  overdue: Placed[];
  /** In the show on air, but no usable start time: shown by order only. */
  notPlaced: Blocker[];
  /** Needs in other shows: not placed in time (no date), counted only. */
  otherShows: number;
  /** Why times are missing or provisional. null = none. */
  limitation: string | null;
  /** Whether times are against the plan clock only (no actual start recorded yet). */
  againstPlanOnly: boolean;
  /** True when time placement is unavailable and only the order-based view applies. */
  orderOnly: boolean;
}

const EMPTY = (w: number, limitation: string | null, otherShows = 0, notPlaced: Blocker[] = []): Upcoming => ({ windowMinutes: w, soon: [], overdue: [], notPlaced, otherShows, limitation, againstPlanOnly: false, orderOnly: true });

export function upcomingByTime(
  groups: { imminent: readonly Blocker[]; later: readonly Blocker[]; general: readonly Blocker[]; elsewhere: readonly Blocker[] },
  live: LiveShow,
  inp: UpcomingInput
): Upcoming {
  const otherShows = groups.elsewhere.length;
  const w = Math.max(1, Math.round(inp.windowMinutes));
  if (!live.showId || live.cues.length === 0) return EMPTY(w, "No show is on air, so times cannot be placed. Needs are listed by cue order.", otherShows, [...groups.later]);
  if (inp.clockAgeMs === null || inp.clockAgeMs > MAX_CLOCK_AGE_MS) {
    return EMPTY(w, inp.clockAgeMs === null ? "The server clock has not been read, so no time window is shown. Needs are listed by cue order." : "The clock reading is too old to place cues in time, so no time window is shown. Needs are listed by cue order.", otherShows, [...groups.later]);
  }
  // Anchor: the current cue, or the first cue before the show starts. Its planned label and the clock now give where "now" sits on the plan clock.
  const sorted = [...live.cues].sort((a, b) => a.order - b.order);
  const anchor = (live.currentOrder !== null ? sorted.find((c) => c.order === live.currentOrder) : undefined) ?? sorted[0];
  const anchorMin = parseTimeLabel(anchor.start);
  if (anchorMin === null) return EMPTY(w, "The cue the show is anchored on has no start time, so times cannot be placed. Needs are listed by cue order.", otherShows, [...groups.later]);
  // How far past the anchor's planned start the wall clock is (nearer side of midnight, so a show across midnight is minutes off, not 23 hours).
  const nowPastAnchor = wrapDeltaMinutes(minuteOfDayIn(inp.nowMs, inp.tz), anchorMin);
  // Planned offsets from the anchor. Start labels are unwrapped over the WHOLE show in cue order, from its first cue: a label more than 12 hours earlier
  // than the one before it is a midnight rollover (any number of them), so a cue at 12:10 AM after one at 11:50 PM is later, not 23 hours earlier. A label
  // that is earlier than the one before it by less than that is NOT a rollover: the sheet is out of order or ambiguous, so that cue is not placed and nothing
  // is guessed. Offsets are then taken relative to the anchor, so the anchor is always at zero however many midnights came before it.
  const absMin = new Map<string, number>();
  const ambiguous = new Set<string>();
  let prev: number | null = null;
  let carry = 0;
  for (const c of sorted) {
    const m = parseTimeLabel(c.start);
    if (m === null) continue;
    let abs = m + carry;
    if (prev !== null && abs < prev) {
      if (prev - abs > 720) { carry += 1440; abs += 1440; }
      else { ambiguous.add(c.id); continue; }
    }
    prev = abs;
    absMin.set(c.id, abs);
  }
  const anchorAbs = absMin.get(anchor.id);
  if (anchorAbs === undefined) return EMPTY(w, "The cue the show is anchored on has start times that are out of order, so times cannot be placed. Needs are listed by cue order.", otherShows, [...groups.later]);
  const offset = new Map<string, number>([...absMin].map(([id, abs]) => [id, abs - anchorAbs]));
  const drift = live.currentOrder !== null ? inp.driftMinutes : null;
  const shift = drift ?? 0;
  const dueIn = (cueId: string, order: number): number | null => {
    const o = offset.get(cueId);
    if (o === undefined) return null; // no start time, or an ambiguous (out of order) one
    void order;
    return o - nowPastAnchor + shift;
  };
  const soon: Placed[] = [];
  const overdue: Placed[] = [];
  const notPlaced: Blocker[] = [];
  const orderOf = new Map(sorted.map((c) => [c.id, c.order] as const));
  for (const b of groups.later) {
    const dues = b.cueIds.map((id) => dueIn(id, orderOf.get(id) ?? 0)).filter((x): x is number => x !== null);
    if (dues.length === 0) { notPlaced.push(b); continue; }
    // The earliest member decides: a section is due when its first cue is.
    const first = Math.min(...dues);
    if (first < 0) overdue.push({ blocker: b, dueInMinutes: Math.round(first) });
    else if (first <= w) soon.push({ blocker: b, dueInMinutes: Math.round(first) });
  }
  soon.sort((a, b) => a.dueInMinutes - b.dueInMinutes || a.blocker.title.localeCompare(b.blocker.title));
  overdue.sort((a, b) => a.dueInMinutes - b.dueInMinutes || a.blocker.title.localeCompare(b.blocker.title));
  const againstPlanOnly = drift === null;
  const notes: string[] = [];
  if (inp.paused) notes.push("The show is on Hold: these times keep moving later until it resumes, so treat them as provisional.");
  if (againstPlanOnly) notes.push(live.currentOrder === null ? "The show has not started, so times are against the plan." : "No actual start is recorded for the current cue, so times are against the plan clock, not the show's real pace.");
  if (notPlaced.length > 0) notes.push(`${notPlaced.length} need${notPlaced.length === 1 ? "" : "s"} on cues with no usable start time (missing, or out of order) ${notPlaced.length === 1 ? "is" : "are"} listed by order only.`);
  if (otherShows > 0) notes.push(`${otherShows} need${otherShows === 1 ? "" : "s"} in other shows ${otherShows === 1 ? "is" : "are"} not placed in time: only the show on air has times.`);
  return { windowMinutes: w, soon, overdue, notPlaced, otherShows, limitation: notes.length ? notes.join(" ") : null, againstPlanOnly, orderOnly: false };
}
