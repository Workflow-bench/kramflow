// Where a reordered cue lands, in words (KF-062). Used for the keyboard-drag announcements and the result of Move up and Move down, so nobody has to
// infer the new order from a position number alone. Pure; the same array-move rule the page and server use.
export interface Insertion { position: number; total: number; after: string | null; before: string | null }

/** The order after moving `from` to `to` (both zero-based), and who the moved item would sit between. */
export function insertionAfterMove(names: readonly string[], from: number, to: number): Insertion | null {
  if (from < 0 || to < 0 || from >= names.length || to >= names.length) return null;
  const next = [...names];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return { position: to + 1, total: names.length, after: to > 0 ? next[to - 1] : null, before: to < next.length - 1 ? next[to + 1] : null };
}
export function describeInsertion(name: string, ins: Insertion): string {
  const where = ins.after && ins.before ? `between ${ins.after} and ${ins.before}` : ins.after ? `after ${ins.after}, at the end` : ins.before ? `before ${ins.before}, at the start` : "alone in the list";
  return `${name} would be position ${ins.position} of ${ins.total}, ${where}.`;
}
export const describeMoved = (name: string, ins: Insertion) => describeInsertion(name, ins).replace("would be", "is now");
