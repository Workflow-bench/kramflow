// Visible filter chips for the Plan list (KF-073) and personal "hide" (KF-079). Pure. Filters narrow what THIS person sees; they never change the
// plan, the timing, bulk actions on other rows, exports or anyone else's view. Match logic is always ALL chosen conditions.
export type FilterKey = "noDuration" | "noPresenter" | "notConfirmed" | "locked";
export interface FilterRow { id: string; duration: number; type?: string; presenter: string | null; status: string }

export const FILTER_DEFS: Record<FilterKey, { label: string; test: (r: FilterRow, ctx: FilterCtx) => boolean; why: string }> = {
  noDuration: { label: "Missing duration", test: (r) => !(r.duration > 0) && r.type !== "break", why: "has a duration" },
  noPresenter: { label: "No presenter", test: (r) => !r.presenter?.trim(), why: "has a presenter" },
  notConfirmed: { label: "Not confirmed", test: (r) => r.status !== "confirmed", why: "is confirmed" },
  locked: { label: "Locked", test: (r, c) => c.lockedIds.has(r.id), why: "is not locked" },
};
export const FILTER_ORDER: FilterKey[] = ["noDuration", "noPresenter", "notConfirmed", "locked"];
export interface FilterCtx { lockedIds: ReadonlySet<string> }

export interface FilterResult<T> { kept: T[]; /** How many rows each chip alone would remove from what the other conditions leave. */ removedBy: Record<FilterKey, number>; hiddenCount: number }
export function applyFilters<T extends FilterRow>(rows: readonly T[], active: readonly FilterKey[], ctx: FilterCtx, protect: ReadonlySet<string> = new Set()): FilterResult<T> {
  const removedBy = { noDuration: 0, noPresenter: 0, notConfirmed: 0, locked: 0 } as Record<FilterKey, number>;
  const kept: T[] = [];
  for (const r of rows) {
    const failing = active.filter((k) => !FILTER_DEFS[k].test(r, ctx));
    // A protected row (the cue on air) is never filtered out of sight: hiding it could hide a live problem.
    if (failing.length === 0 || protect.has(r.id)) { kept.push(r); continue; }
    for (const k of failing) removedBy[k] += 1;
  }
  return { kept, removedBy, hiddenCount: rows.length - kept.length };
}
export const toggleFilter = (active: readonly FilterKey[], k: FilterKey): FilterKey[] => (active.includes(k) ? active.filter((x) => x !== k) : [...active, k]);

/** The sentence beside the chips: count, logic, and where hidden rows went. */
export function filterSummary(shown: number, total: number, active: readonly FilterKey[]): string {
  if (active.length === 0) return `${total} cue${total === 1 ? "" : "s"}`;
  const names = active.map((k) => FILTER_DEFS[k].label).join(" and ");
  return `Showing ${shown} of ${total} cue${total === 1 ? "" : "s"} that match ${active.length > 1 ? "all of: " : ""}${names}.`;
}
/** Why one cue is not in the list: which chips it fails. Empty when it is shown. */
export function whyHidden(r: FilterRow, active: readonly FilterKey[], ctx: FilterCtx): string[] {
  return active.filter((k) => !FILTER_DEFS[k].test(r, ctx)).map((k) => `It doesn't match "${FILTER_DEFS[k].label}" (the cue must be one that ${k === "locked" ? "is locked" : k === "notConfirmed" ? "is not confirmed" : k === "noDuration" ? "has no duration" : "has no presenter"}).`);
}

// ---- Personal hide (KF-079) ---------------------------------------------------------------------------------------------------------------
/** Rows this person chose to hide. The row stays in the plan, in totals, in timing, in exports and for everyone else. The live cue is never hidden. */
export function applyHidden<T extends { id: string }>(rows: readonly T[], hidden: ReadonlySet<string>, protect: ReadonlySet<string> = new Set()): { kept: T[]; hiddenCount: number } {
  const kept = rows.filter((r) => !hidden.has(r.id) || protect.has(r.id));
  return { kept, hiddenCount: rows.length - kept.length };
}
export const hiddenKey = (eventId: string) => `kramflow.hiddencues.v1.${eventId}`;
export const HIDE_SENTENCE = "Hidden only on your screen. It stays in the plan, the timing, exports and everyone else's view.";
/** What a SHARED exclusion does to timing, stated before it is applied (the opposite of a personal hide). */
export function excludeEffect(kind: "cut" | "mute", name: string, durationMinutes: number): string {
  const m = durationMinutes > 0 ? `${durationMinutes} min` : "its time";
  return kind === "cut"
    ? `Cutting "${name}" is shared: it leaves the run for everyone and removes ${m} from the total. Later start times that are computed move earlier.`
    : `Muting "${name}" is shared: it stays in the run and keeps its ${m}, but its cues no longer fire.`;
}
