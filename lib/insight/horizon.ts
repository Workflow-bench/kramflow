// A personal horizon (KF-361): the calls, cues, prep tasks and changes that matter to ONE person in the next N minutes (adjustable). Anything overdue or unresolved that comes
// BEFORE the window is kept at the top, never dropped: the window decides what is "upcoming", not what is urgent.
export type HorizonKind = "call" | "cue" | "prep" | "change";
export interface HorizonItem { kind: HorizonKind; at: number | null; title: string; detail?: string; unresolved?: boolean }
export interface Horizon { windowMinutes: number; overdue: HorizonItem[]; upcoming: HorizonItem[]; later: number; empty: string | null }
export const HORIZON_CHOICES = [10, 20, 30, 60] as const;
export function horizonFor(items: readonly HorizonItem[], nowMs: number, windowMinutes = 10): Horizon {
  const w = (HORIZON_CHOICES as readonly number[]).includes(windowMinutes) ? windowMinutes : 10;
  const end = nowMs + w * 60_000;
  const overdue = items.filter((i) => i.unresolved && i.at !== null && i.at < nowMs).sort((a, b) => (a.at as number) - (b.at as number));
  const upcoming = items.filter((i) => !overdue.includes(i) && (i.at === null ? i.unresolved === true : i.at >= nowMs && i.at <= end)).sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
  const later = items.filter((i) => !overdue.includes(i) && !upcoming.includes(i) && i.at !== null && i.at > end).length;
  return { windowMinutes: w, overdue, upcoming, later, empty: overdue.length + upcoming.length === 0 ? `Nothing for you in the next ${w} minutes${later ? `; ${later} later item${later === 1 ? " follows" : "s follow"}` : ""}.` : null };
}
