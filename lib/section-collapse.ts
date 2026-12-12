// Inventory KF-078: predictable collapse and expand for Plan sections.
//
// Collapsing is DISPLAY ONLY. Hidden rows stay in the list the page holds, so
// totals, schedule checks, exports, selection and bulk actions still see every
// cue. A section is identified by its stable partition id (never its label or
// position), so renaming or reordering sections does not change what is
// collapsed. Cues that are live (current, next, on deck) stay visible inside a
// collapsed section so the running show is never hidden.
//
// Scope of the preference: this browser, for this session of this event. It is
// a personal view setting and is never shared with other operators.

export const NO_SECTION_KEY = "none";
export const sectionKey = (partitionId: string | null): string => partitionId ?? NO_SECTION_KEY;

export function storageKey(eventId: string, sessionId: string): string {
  return `kf:collapsedSections:${eventId}:${sessionId}`;
}

/** Corrupt or stale storage never breaks the page; unknown ids are dropped. */
export function parseStored(raw: string | null, validKeys: Iterable<string>): Set<string> {
  if (!raw) return new Set();
  const valid = new Set(validKeys);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((k): k is string => typeof k === "string" && valid.has(k)));
  } catch {
    return new Set();
  }
}

export const serialize = (collapsed: ReadonlySet<string>): string => JSON.stringify([...collapsed].sort());

export function toggled(collapsed: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(collapsed);
  if (!next.delete(key)) next.add(key);
  return next;
}

export const collapseAll = (keys: Iterable<string>): Set<string> => new Set(keys);
export const expandAll = (): Set<string> => new Set();
export const without = (collapsed: ReadonlySet<string>, key: string): Set<string> => {
  const next = new Set(collapsed);
  next.delete(key);
  return next;
};

export interface SectionView<T> {
  collapsed: boolean;
  /** Rows to render. */
  shown: T[];
  /** Rows not rendered because the section is collapsed. */
  hiddenCount: number;
  /** Live rows kept visible although the section is collapsed. */
  liveKept: number;
}

export function sectionView<T>(rows: T[], collapsed: boolean, isLive: (row: T) => boolean): SectionView<T> {
  if (!collapsed) return { collapsed: false, shown: rows, hiddenCount: 0, liveKept: 0 };
  const shown = rows.filter(isLive);
  return { collapsed: true, shown, hiddenCount: rows.length - shown.length, liveKept: shown.length };
}

/** "3 cues hidden" / "1 cue hidden, 1 live cue shown" for the header and screen readers. */
export function hiddenSummary(v: SectionView<unknown>): string {
  if (!v.collapsed) return "";
  const hidden = `${v.hiddenCount} ${v.hiddenCount === 1 ? "cue" : "cues"} hidden`;
  return v.liveKept > 0 ? `${hidden}; ${v.liveKept} live ${v.liveKept === 1 ? "cue" : "cues"} still shown` : hidden;
}
