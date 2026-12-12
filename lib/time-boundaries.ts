// Inventory KF-102: time boundaries, in one place. A plan time like "9:30 AM" is a WALL-CLOCK label in the EVENT's time
// zone, on the event's day; an instant (the moment something happened) is a UTC timestamp. Comparing them needs the event's
// zone, not the browser's: an operator whose laptop is in another zone must see the same drift as the one in the venue.
// Everything here is pure and takes the zone explicitly; with no zone it uses the runtime's own (the old behaviour).

const FMT_CACHE = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string | undefined): Intl.DateTimeFormat {
  const key = tz ?? "";
  let f = FMT_CACHE.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    FMT_CACHE.set(key, f);
  }
  return f;
}

export interface WallParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** minutes since local midnight, 0..1439 */
  minuteOfDay: number;
  /** YYYY-MM-DD in that zone: the event's calendar day */
  dayKey: string;
}

export function isValidZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function wallParts(instant: Date | string | number, tz?: string): WallParts {
  const d = instant instanceof Date ? instant : new Date(instant);
  const p: Record<string, number> = {};
  for (const part of fmt(tz).formatToParts(d)) if (part.type !== "literal") p[part.type] = Number(part.value);
  const hour = p.hour === 24 ? 0 : p.hour;
  return { year: p.year, month: p.month, day: p.day, hour, minute: p.minute, second: p.second, minuteOfDay: hour * 60 + p.minute, dayKey: `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}` };
}

export const minuteOfDayIn = (instant: Date | string | number, tz?: string): number => wallParts(instant, tz).minuteOfDay;
export const dayKeyIn = (instant: Date | string | number, tz?: string): string => wallParts(instant, tz).dayKey;

/** The zone's offset from UTC at an instant, in minutes (positive east of UTC). */
export function offsetMinutes(instant: Date | number, tz?: string): number {
  const t = instant instanceof Date ? instant.getTime() : instant;
  const w = wallParts(t, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60_000);
}

export type WallResolution = "ok" | "gap" | "ambiguous";
export interface WallInstant {
  instant: Date;
  /** ok: exactly one instant. gap: the wall time does not exist (clocks jumped forward) so the instant after the jump is used.
   *  ambiguous: it happens twice (clocks went back); the FIRST occurrence is used. Never silently wrong: callers can show it. */
  resolution: WallResolution;
}

/** The instant a wall-clock label means on a given calendar day in a zone. `dayKey` is YYYY-MM-DD, `minuteOfDay` may be
 *  <0 or >=1440 (a cue that runs past midnight) and rolls the calendar day. */
export function wallToInstant(dayKey: string, minuteOfDay: number, tz?: string): WallInstant {
  const [y, m, d] = dayKey.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, 0, 0) + minuteOfDay * 60_000; // the wall time pretended to be UTC
  const target = wallParts(naive, "UTC");
  const candidates = new Set<number>();
  // Offsets either side of the target: a transition within a day shows up as two different offsets.
  for (const probe of [naive - 24 * 3_600_000, naive, naive + 24 * 3_600_000]) {
    const off = offsetMinutes(probe, tz);
    const cand = naive - off * 60_000;
    const back = wallParts(cand, tz);
    if (back.dayKey === target.dayKey && back.minuteOfDay === target.minuteOfDay) candidates.add(cand);
  }
  const found = [...candidates].sort((a, b) => a - b);
  if (found.length === 1) return { instant: new Date(found[0]), resolution: "ok" };
  if (found.length > 1) return { instant: new Date(found[0]), resolution: "ambiguous" };
  // A gap: no instant has that wall time. Use the instant `minuteOfDay` after the jump (the wall time pushed forward).
  // (the offset from BEFORE the jump: 2:30 asked, 2:30 EST elapsed = 3:30 EDT)
  const off = Math.min(offsetMinutes(naive - 24 * 3_600_000, tz), offsetMinutes(naive + 24 * 3_600_000, tz));
  return { instant: new Date(naive - off * 60_000), resolution: "gap" };
}

/** Signed minutes from a planned wall-clock minute-of-day to an actual one, on the nearer side of midnight (a show that crosses
 *  midnight is minutes off, not ~23 hours). Positive = actual is LATER than planned (behind schedule). */
export function wrapDeltaMinutes(actualMinuteOfDay: number, plannedMinuteOfDay: number): number {
  let diff = actualMinuteOfDay - plannedMinuteOfDay;
  if (diff > 720) diff -= 1440;
  if (diff < -720) diff += 1440;
  return diff;
}

/** Drift of an instant against a planned wall-clock minute, in the event's zone. */
export function driftAgainstPlan(actual: Date | string | number, plannedMinuteOfDay: number, tz?: string): number {
  return wrapDeltaMinutes(minuteOfDayIn(actual, tz), plannedMinuteOfDay);
}

/** Whole minutes between two instants, rounded half away from zero (seconds are never silently dropped to a wrong sign). */
export function elapsedMinutes(from: Date | string | number, to: Date | string | number): number {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Math.sign(ms) * Math.round(Math.abs(ms) / 60_000);
}

export const MAX_DURATION_MINUTES = 24 * 60;
export type DurationCheck = { ok: true; minutes: number } | { ok: false; reason: "negative" | "not-a-number" | "overflow"; minutes: number };
/** A planned duration: whole minutes, 0..24h. Negative, NaN and more-than-a-day are named, not clamped without a word. */
export function checkDuration(raw: number): DurationCheck {
  if (!Number.isFinite(raw)) return { ok: false, reason: "not-a-number", minutes: 0 };
  const minutes = Math.round(raw);
  if (minutes < 0) return { ok: false, reason: "negative", minutes: 0 };
  if (minutes > MAX_DURATION_MINUTES) return { ok: false, reason: "overflow", minutes: MAX_DURATION_MINUTES };
  return { ok: true, minutes };
}

/** A clock label for an instant in the event's zone, in the event's 12/24-hour format. */
export function formatWallClock(instant: Date | string | number, opts: { tz?: string; format?: "12h" | "24h" } = {}): string {
  return new Date(instant).toLocaleTimeString("en-US", { timeZone: opts.tz, hour: opts.format === "24h" ? "2-digit" : "numeric", minute: "2-digit", hourCycle: opts.format === "24h" ? "h23" : "h12" });
}
