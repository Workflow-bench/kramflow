// Which pinned links fit in the width the navigation actually has. Pure so it is testable without a browser.
// Least-important optional links move to More first, last-in-registry-order first; the core links go only when even they do not
// fit, and then the bar becomes one labelled "current page" disclosure.
export interface FitItem { id: string; width: number; optional: boolean }
export interface FitInput {
  items: readonly FitItem[]; // bar order
  available: number;
  gap: number;
  /** Width of the More trigger, reserved before any link is fitted. */
  moreWidth: number;
  /** True when More has anything to hold regardless of overflow (unpinned tools always exist). */
  moreAlways: boolean;
}
export interface FitResult { visible: string[]; compact: boolean }

const rowWidth = (widths: number[], gap: number) => widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.length - 1);

export function fitNav({ items, available, gap, moreWidth, moreAlways }: FitInput): FitResult {
  let keep = [...items];
  const widthWith = (list: readonly FitItem[], moreShown: boolean) => rowWidth([...list.map((i) => i.width), ...(moreShown ? [moreWidth] : [])], gap);
  while (keep.length) {
    const dropped = keep.length < items.length;
    if (widthWith(keep, moreAlways || dropped) <= available) return { visible: keep.map((i) => i.id), compact: false };
    let at = -1;
    for (let i = keep.length - 1; i >= 0; i--) if (keep[i].optional) { at = i; break; }
    if (at < 0) break;
    keep = keep.filter((_, i) => i !== at);
  }
  return { visible: [], compact: true };
}
