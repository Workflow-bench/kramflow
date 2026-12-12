"use client";

import { useEffect, useLayoutEffect, type RefObject } from "react";
import { placePopup } from "./place";

// Keeps an open popup inside the viewport: sideways shift into an 8px gutter, flip above the anchor when there is more room, a
// maximum height with internal scrolling, and a maximum width. It writes inline styles directly (no state), measures real
// rectangles, and re-runs on resize, visual-viewport changes (zoom, on-screen keyboard), scrolling and content size changes.
// useLayoutEffect so the first painted frame is already corrected. Safe to call with a popup that is not mounted (open=false).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function usePopupPlacement(open: boolean, anchorRef: RefObject<HTMLElement | null>, popupRef: RefObject<HTMLElement | null>, gutter = 8) {
  useIsoLayoutEffect(() => {
    if (!open) return;
    const popup = popupRef.current;
    const anchor = anchorRef.current;
    if (!popup || !anchor) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const vv = window.visualViewport;
      const viewport = { width: document.documentElement.clientWidth || window.innerWidth, height: vv?.height ?? window.innerHeight };
      const dx = Number(popup.dataset.dx || 0);
      const a = anchor.getBoundingClientRect();
      // Clearing the height below also clears the popup's own scroll position, and this runs on every scroll (including the popup's):
      // keep it, or a menu taller than its room snaps back to the top and the rows further down can never be reached.
      const scrolled = popup.scrollTop;
      // Clear what we set before measuring, so width/height reflect the popup's natural size at this viewport.
      popup.style.maxWidth = `${Math.max(0, viewport.width - gutter * 2)}px`;
      popup.style.maxHeight = "";
      const r = popup.getBoundingClientRect();
      const placed = placePopup(a, { width: r.width, height: popup.scrollHeight, left: r.left - dx }, viewport, gutter);
      popup.dataset.dx = String(placed.dx);
      popup.style.translate = placed.dx ? `${placed.dx}px 0` : ""; // `translate` composes with the rise animation; `transform` would be overridden by it
      popup.style.maxWidth = `${placed.maxWidth}px`;
      popup.style.maxHeight = `${placed.maxHeight}px`;
      popup.style.overflowY = "auto";
      popup.style.top = placed.up ? "auto" : "";
      popup.style.bottom = placed.up ? "100%" : "";
      popup.style.marginTop = placed.up ? "0" : "";
      popup.style.marginBottom = placed.up ? "6px" : "";
      popup.scrollTop = scrolled;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    apply();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(popup);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [open, anchorRef, popupRef, gutter]);
}
