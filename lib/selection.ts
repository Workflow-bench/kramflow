// KF-057: the selection rules in one place so Plan's behaviour is testable without the page: Shift ranges, select all, and what survives an operation.
export interface SelectRow { id: string }

/** The ids between two clicked rows, inclusive, in the order the rows are SHOWN (so a filter or collapsed section is respected). */
export function rangeBetween(shownIds: readonly string[], fromId: string, toId: string): string[] {
  const a = shownIds.indexOf(fromId);
  const b = shownIds.indexOf(toId);
  if (a < 0 || b < 0) return b >= 0 ? [toId] : [];
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return shownIds.slice(lo, hi + 1);
}

/** Toggle one row or extend a Shift range from the last clicked row. Returns the new selection and the new anchor. */
export function applyToggle(selected: ReadonlySet<string>, shownIds: readonly string[], id: string, checked: boolean, shiftKey: boolean, anchor: string | null): { selected: Set<string>; anchor: string } {
  const next = new Set(selected);
  const ids = shiftKey && anchor && anchor !== id ? rangeBetween(shownIds, anchor, id) : [id];
  for (const x of ids) {
    if (checked) next.add(x);
    else next.delete(x);
  }
  return { selected: next, anchor: id };
}

/** After an edit, keep the selection only for cues that still exist (a deleted or moved-away cue cannot stay selected), optionally narrowed to retry targets. */
export function retainSelection(selected: ReadonlySet<string>, existingIds: ReadonlySet<string> | readonly string[], only?: readonly string[]): Set<string> {
  const exist = existingIds instanceof Set ? existingIds : new Set(existingIds);
  const keep = only ? new Set(only) : null;
  return new Set([...selected].filter((id) => exist.has(id) && (!keep || keep.has(id))));
}
