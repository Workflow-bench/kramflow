// Inventory KF-049: protect the live structure of a running show. Editing a
// plan is normal; deleting the cue that is on air (or held) right now is a
// structural change to the run, so it must be deliberate. This only decides
// WHICH rows are at risk; the page asks for confirmation. It does not block
// the edit: the server already keeps the live pointer consistent when a cue
// is removed (delete_program), and the existing Undo window still applies.

export interface LiveRiskContext {
  /** The session being edited is the live session, and the show is live or on hold. */
  running: boolean;
  /** 1-based order of the current cue in that session, or null. */
  currentOrder: number | null;
}

/** The current live cue among `rows`, if the show is running and it is in the set. */
export function liveCueAmong<T extends { sort_order: number }>(rows: T[], ctx: LiveRiskContext): T | null {
  if (!ctx.running || ctx.currentOrder === null) return null;
  return rows.find((r) => r.sort_order === ctx.currentOrder) ?? null;
}

export function liveDeleteWarning(cueName: string, onHold: boolean, alsoRemoving: number): { title: string; description: string } {
  const others = alsoRemoving > 0 ? ` and ${alsoRemoving} other ${alsoRemoving === 1 ? "cue" : "cues"}` : "";
  return {
    title: "Delete the live cue?",
    description: `“${cueName.trim() || "Untitled cue"}”${others} ${onHold ? "is the cue the show is holding on" : "is on air now"}. Removing it changes the running show. You'll get a few seconds to undo it after.`,
  };
}

/**
 * KF-070: while a search is active the list is filtered, and the cue on air can fall out of it. The live cue is pinned
 * above the results so the person never loses where the show is. Returns it only when it is hidden by the filter.
 */
export function pinnedLiveRow<T extends { id: string; sort_order: number }>(all: T[], shown: T[], currentOrder: number | null, searching: boolean): T | null {
  if (!searching || currentOrder === null) return null;
  const live = all.find((r) => r.sort_order === currentOrder);
  if (!live || shown.some((r) => r.id === live.id)) return null;
  return live;
}

export type LiveMoveEffect = { kind: "live-cue"; name: string } | { kind: "crosses-live"; name: string; liveName: string } | null;

/**
 * KF-049: moving the cue that is on air, or moving another cue across it, changes what the running show points at and what
 * comes next. `rows` is the session in its current order; `afterId` is where the move lands (null = first).
 * Does not stop the move: the page asks first.
 */
export function liveMoveEffect<T extends { id: string; sort_order: number; name: string }>(rows: T[], movedId: string, afterId: string | null, ctx: LiveRiskContext): LiveMoveEffect {
  const live = liveCueAmong(rows, ctx);
  if (!live) return null;
  const moved = rows.find((r) => r.id === movedId);
  if (!moved) return null;
  const without = rows.filter((r) => r.id !== movedId);
  const at = afterId === null ? 0 : without.findIndex((r) => r.id === afterId) + 1;
  if (afterId !== null && at === 0) return null; // unknown anchor: the server will refuse it
  const next = [...without.slice(0, at), moved, ...without.slice(at)];
  const before = rows.findIndex((r) => r.id === moved.id);
  const after = next.findIndex((r) => r.id === moved.id);
  if (before === after) return null;
  if (moved.id === live.id) return { kind: "live-cue", name: moved.name };
  const liveBefore = rows.findIndex((r) => r.id === live.id);
  const liveAfter = next.findIndex((r) => r.id === live.id);
  return liveBefore !== liveAfter ? { kind: "crosses-live", name: moved.name, liveName: live.name } : null;
}

export function liveMoveWarning(e: NonNullable<LiveMoveEffect>): { title: string; description: string } {
  const n = (s: string) => `“${s.trim() || "Untitled cue"}”`;
  return e.kind === "live-cue"
    ? { title: "Move the live cue?", description: `${n(e.name)} is on air or held now. Moving it changes the running show. Check the run strip afterwards.` }
    : { title: "Move a cue across the live position?", description: `Moving ${n(e.name)} changes where ${n(e.liveName)} sits in the order, so what comes next may change. Check the run strip afterwards.` };
}
