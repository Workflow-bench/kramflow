// Where a popup goes so it stays on screen: pure geometry, tested without a browser. The component measures real rectangles and
// applies this; nothing here reads the DOM.
export interface Rect { left: number; right: number; top: number; bottom: number; width: number; height: number }
export interface Placement {
  /** Horizontal shift (px) to apply to the popup's natural position. */
  dx: number;
  /** Open above the anchor instead of below. */
  up: boolean;
  /** Maximum popup height; the popup scrolls inside it. */
  maxHeight: number;
  /** Maximum popup width. */
  maxWidth: number;
}
export function placePopup(anchor: Rect, popup: { width: number; height: number; left: number }, viewport: { width: number; height: number }, gutter = 8, gap = 6): Placement {
  const maxWidth = Math.max(0, viewport.width - gutter * 2);
  const width = Math.min(popup.width, maxWidth);
  // The popup's current left edge already reflects its alignment against the anchor; shift only as far as needed.
  let left = popup.left;
  if (left + width > viewport.width - gutter) left = viewport.width - gutter - width;
  if (left < gutter) left = gutter;
  const dx = left - popup.left;
  const below = viewport.height - anchor.bottom - gap - gutter;
  const above = anchor.top - gap - gutter;
  const up = popup.height > below && above > below;
  return { dx, up, maxHeight: Math.max(120, Math.floor(up ? above : below)), maxWidth };
}
