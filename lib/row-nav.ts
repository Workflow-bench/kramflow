// Keyboard movement between Plan rows (KF-055). Pure: the page decides when a key may act (never while typing, see lib/shortcut-guard.ts).
export type NavKey = "ArrowDown" | "ArrowUp" | "Home" | "End";
export const isNavKey = (k: string): k is NavKey => k === "ArrowDown" || k === "ArrowUp" || k === "Home" || k === "End";

/** The row to move focus to, or null when there is nowhere to go (empty list, or already at the edge). Moving never wraps. */
export function nextRowId(ids: readonly string[], current: string | null, key: NavKey): string | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  let j: number;
  if (key === "Home") j = 0;
  else if (key === "End") j = ids.length - 1;
  else if (i < 0) j = key === "ArrowDown" ? 0 : ids.length - 1;
  else j = key === "ArrowDown" ? i + 1 : i - 1;
  if (j < 0 || j >= ids.length || j === i) return null;
  return ids[j];
}

/** What the "?" help lists. Every action here also has a visible button or menu item: shortcuts are never the only way. */
export const PLAN_SHORTCUTS: { keys: string; does: string }[] = [
  { keys: "Arrow Up / Arrow Down", does: "Move between rows while a row has focus. Home and End jump to the first and last row." },
  { keys: "Ctrl or Cmd + A", does: "Select every cue in the current list (not while typing)." },
  { keys: "Escape", does: "Close bulk edit, then clear the selection." },
  { keys: "?", does: "Show this list." },
];
