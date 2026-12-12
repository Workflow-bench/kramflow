import { useEffect, type RefObject } from "react";

// Was hand-copied into components/ui/select.tsx and components/ui/
// overflow-menu.tsx (the latter's own comment already pointed at the
// former as "the same reason"), plus a third, partial copy in
// components/dashboard/help-menu.tsx that only handled the outside-click
// half — dropdown/menu dismissal drifting apart is exactly the kind of
// gap that duplication invites: help-menu.tsx had no Escape-to-close at
// all until this was unified.
// `reason` lets a caller return focus to its trigger on Escape (APG) while
// leaving focus wherever the user clicked or tabbed on an outside dismissal.
//
// F04 (whole-app audit, 2026-12): an outside *mousedown* closed the popup, but keyboard focus leaving it (Tab past the last
// control) did not, so the popup stayed open behind the user's focus and Escape (listened for on the popup's own subtree)
// no longer reached it. Focus moving outside now dismisses too, with reason "focus": the caller must not move focus, because
// the user already put it somewhere new.
//
// Top-overlay ownership: a modal dialog opened FROM inside this popup is usually portalled outside its DOM subtree. Focus or a
// press landing in such a layer (a modal/alert dialog that does not itself contain this popup) belongs to the layer above,
// so it is not an "outside" dismissal of this popup.
export type DismissReason = "outside" | "escape" | "focus";

const LAYER_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

function isInLayerAbove(target: Node | null, root: HTMLElement): boolean {
  const el = target instanceof Element ? target : target?.parentElement ?? null;
  const layer = el?.closest(LAYER_SELECTOR);
  return !!layer && !layer.contains(root);
}

export function useDismissOnOutsideOrEscape(
  rootRef: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: (reason: DismissReason) => void
) {
  useEffect(() => {
    if (!open) return;
    function onMouseDownOutside(e: MouseEvent) {
      const root = rootRef.current;
      const target = e.target as Node | null;
      if (!root || !target || root.contains(target) || isInLayerAbove(target, root)) return;
      onClose("outside");
    }
    function onFocusIn(e: FocusEvent) {
      const root = rootRef.current;
      const target = e.target as Node | null;
      if (!root || !target || root.contains(target) || isInLayerAbove(target, root)) return;
      onClose("focus");
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Scoped to this dropdown's own DOM subtree (not window) and stops
      // the keypress from bubbling further — otherwise a parent Modal's own
      // window-level Escape listener (see components/ui/modal.tsx) fires on
      // the same keypress and closes the whole form behind this dropdown,
      // discarding whatever the operator had typed.
      e.stopPropagation();
      onClose("escape");
    }
    document.addEventListener("mousedown", onMouseDownOutside);
    document.addEventListener("focusin", onFocusIn);
    const root = rootRef.current;
    root?.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDownOutside);
      document.removeEventListener("focusin", onFocusIn);
      root?.removeEventListener("keydown", onKeyDown);
    };
  }, [open, rootRef, onClose]);
}
