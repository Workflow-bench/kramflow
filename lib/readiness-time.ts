import { driftMinutes, type LiveState, type Session } from "@/lib/types";
import { DEFAULT_UPCOMING_MINUTES, UPCOMING_CHOICES } from "@/lib/readiness-upcoming";
import type { TimeFocus } from "@/lib/readiness-view";

/** The time inputs the upcoming-needs filter needs, from the live state, the plan and how old the last server read is. Pure. */
export function timeFocusFor(args: { state: LiveState; sessions: readonly Session[]; tz?: string; windowMinutes: number; clockAgeMs: number | null }): TimeFocus {
  const show = args.sessions.find((s) => s.id === args.state.activeSessionId);
  const order = args.state.progressBySession[args.state.activeSessionId]?.currentOrder ?? null;
  const cur = show && order !== null ? show.items.find((p) => p.order === order) : undefined;
  return { tz: args.tz, windowMinutes: args.windowMinutes, clockAgeMs: args.clockAgeMs, paused: Boolean(args.state.pausedAt), driftMinutes: cur ? driftMinutes(cur, args.state, args.tz) : null };
}

const KEY = "kramflow.upcomingWindowMinutes";
/** The person's chosen window: a per-viewer display convenience only. Never throws, never an operational setting. */
export function readUpcomingWindow(): number {
  try {
    const n = Number(globalThis.localStorage?.getItem(KEY));
    return (UPCOMING_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_UPCOMING_MINUTES;
  } catch {
    return DEFAULT_UPCOMING_MINUTES;
  }
}
export function writeUpcomingWindow(n: number): void {
  try {
    globalThis.localStorage?.setItem(KEY, String(n));
  } catch {
    /* storage unavailable: the choice lasts for this visit only */
  }
}
