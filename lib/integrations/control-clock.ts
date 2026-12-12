// Time the device-control screen may TRUST (remaining-local R2). An intent's expiry is a SERVER time. The device's wall clock can be minutes off or can jump, so it is never compared with the
// expiry. Instead each valid read gives an anchor: the server's own time in that answer plus this device's MONOTONIC clock at the moment it arrived. "Now" is the server time advanced by
// monotonic elapsed time, for a bounded freshness window. The wall clock is used only as a tripwire: if it and the monotonic clock disagree about how long has passed (a clock change, or the
// device slept), the anchor is no longer trusted and expiry is reported as UNCHECKABLE, never as proof of anything. Pure: callers pass both clocks in.
export interface ClockAnchor { serverMs: number; monoMs: number; wallMs: number }
export type TimeTrust = { ok: true; nowMs: number } | { ok: false; why: "stale" | "wall-clock-changed" | "monotonic-went-backwards" };
/** Longest a read stays good for judging expiry. The screen re-reads more often than this while it is open. */
export const FRESH_MS = 90_000;
/** How far the wall and monotonic clocks may disagree about elapsed time before the wall clock is considered changed (or the device asleep). */
export const WALL_SLACK_MS = 15_000;

export const anchorFrom = (serverMs: number, monoMs: number, wallMs: number): ClockAnchor => ({ serverMs, monoMs, wallMs });
export function trustedNow(a: ClockAnchor | null, monoMs: number, wallMs: number): TimeTrust {
  if (!a) return { ok: false, why: "stale" };
  const mono = monoMs - a.monoMs;
  if (mono < 0) return { ok: false, why: "monotonic-went-backwards" };
  if (Math.abs((wallMs - a.wallMs) - mono) > WALL_SLACK_MS) return { ok: false, why: "wall-clock-changed" };
  if (mono > FRESH_MS) return { ok: false, why: "stale" };
  return { ok: true, nowMs: a.serverMs + mono };
}
export const untrustedWords = (why: Extract<TimeTrust, { ok: false }>["why"]) => why === "stale" ? "The last read is too old to judge expiry." : why === "wall-clock-changed" ? "This device's clock changed (or it was asleep) since the last read." : "This device's timer went backwards.";
