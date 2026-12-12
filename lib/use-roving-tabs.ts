"use client";

import { useCallback } from "react";

// Keyboard behaviour for a horizontal tab list, per the WAI-ARIA Authoring Practices "Tabs" pattern
// (https://www.w3.org/WAI/ARIA/apg/patterns/tabs/): ONE tab stop (the selected tab; the others are tabIndex -1), Left/Right move
// between tabs and wrap, Home/End jump to the first/last. Activation is AUTOMATIC (selection follows focus): the panels of the one
// screen that uses this render from data already on the page, so showing one costs nothing and does not write or fetch anything. A tab
// list whose panels did real work on selection should use manual activation instead.
// Up/Down are deliberately not handled, so native vertical page scrolling keeps working. Modified keys (Ctrl/Alt/Meta/Shift) pass
// through to the browser. The focused tab is brought into view horizontally inside its own scroller only (focus uses preventScroll), so
// a long tab strip on a phone never scrolls the page sideways or jumps it vertically.
export function useRovingTabs<T extends string>({ ids, value, onChange, domId }: { ids: readonly T[]; value: T; onChange: (id: T) => void; domId: (id: T) => string }) {
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const current = ids.findIndex((id) => domId(id) === (e.target as HTMLElement).closest("[role=tab]")?.id);
      if (current < 0) return;
      let next = current;
      if (e.key === "ArrowRight") next = (current + 1) % ids.length;
      else if (e.key === "ArrowLeft") next = (current - 1 + ids.length) % ids.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = ids.length - 1;
      else return;
      e.preventDefault();
      const to = ids[next];
      onChange(to);
      const el = document.getElementById(domId(to));
      if (el) {
        el.focus({ preventScroll: true });
        revealHorizontally(e.currentTarget, el);
        // The strip has padding at both ends: landing on the first/last tab shows that padding too, not a tab flush against the edge.
        if (el.getBoundingClientRect().width <= e.currentTarget.getBoundingClientRect().width) {
          if (next === 0) e.currentTarget.scrollLeft = 0;
          else if (next === ids.length - 1) e.currentTarget.scrollLeft = e.currentTarget.scrollWidth;
        }
      }
    },
    [ids, onChange, domId]
  );
  /** The tab stop: only the selected tab is reachable with Tab; the others are reached with the arrow keys. */
  const tabIndexFor = (id: T) => (id === value ? 0 : -1);
  return { onKeyDown, tabIndexFor };
}

/** Scroll `list` (never the page) just enough that `el` is fully visible horizontally. */
export function revealHorizontally(list: HTMLElement, el: HTMLElement) {
  const l = list.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // A tab wider than the strip (very large text on a narrow screen) cannot fit: show its start, where its label begins.
  if (r.left < l.left || r.width > l.width) list.scrollLeft += r.left - l.left;
  else if (r.right > l.right) list.scrollLeft += r.right - l.right;
}
