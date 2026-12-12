"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

// Layout effect, not a passive one (2026-12, the "commit-to-effect" gap): a dialog opened by a NON-discrete update (a timer, a
// resolved fetch) was on screen before passive effects ran, so for that window focus stayed on the control behind it, the page
// behind was not inert and Escape had no listener — a key could act on the page behind the dialog. Layout effects run in the same
// task as the DOM commit, before the browser handles another event. (useEffect on the server, where there is no layout.)
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Shared by Modal and ConfirmDialog — the one place both dialog primitives
// get initial focus, a real Tab trap, and focus restoration from, instead
// of drifting into two different levels of rigor the way they had before
// (2026-09-01 UI/UX audit finding #8: "share visual styling but not
// reliable autofocus, trapping, or restoration" — ConfirmDialog had partial
// initial-focus handling of its own, Modal had none, and neither trapped
// Tab or restored focus on close).
//
// The Tab trap is a listener on the dialog's own container, not
// `document` — that's what makes two stacked dialogs (see overlay-stack.ts)
// just work without each needing to know whether it's the topmost one: a
// Tab keydown only ever bubbles up through whichever dialog's subtree
// currently has focus, so the inner (topmost) dialog's own listener is the
// only one that ever sees it.
//
// The page behind an open dialog is made `inert` (see inertOutside below), so
// pointer, keyboard and assistive-technology access are all excluded, not only
// the Tab sequence. The backdrop (`onClick={onClose}`) remains the pointer dismiss.
// Full modal exclusion (WCAG 2.4.3 / 4.1.2 for AT users): while a dialog is open,
// everything outside its ancestor chain is made `inert`. The backdrop stops pointer
// input and the focus trap stops Tab, but without `inert` the page behind stays in the
// accessibility tree and can be reached by screen-reader navigation. Walks from the
// dialog up to <body>, marking each ancestor's siblings. Returns a restore function
// that puts back exactly what it changed (a sibling that was already inert stays so).
// Reference-counted. Each open dialog marks the siblings of its ancestor chain. An
// element is made inert once and stays inert until EVERY dialog that marked it has
// closed, in any order. So closing an upper dialog never reactivates background that
// a lower dialog still excludes, and closing a lower dialog while an upper one is open
// keeps the content beneath the upper one excluded. `wasInert` is the state before the
// first dialog touched the element; it is restored only when the count reaches zero.
const inertMarks = new Map<HTMLElement, { count: number; wasInert: boolean }>();

export function inertOutside(target: HTMLElement): () => void {
  const marked: HTMLElement[] = [];
  let node: HTMLElement | null = target;
  while (node && node !== document.body && node.parentElement) {
    for (const sib of Array.from(node.parentElement.children) as HTMLElement[]) {
      if (sib === node || sib.tagName === "SCRIPT" || sib.tagName === "STYLE") continue;
      const mark = inertMarks.get(sib);
      if (mark) {
        mark.count += 1;
      } else {
        inertMarks.set(sib, { count: 1, wasInert: sib.hasAttribute("inert") });
        sib.setAttribute("inert", "");
      }
      marked.push(sib);
    }
    node = node.parentElement;
  }
  // One release per dialog. A second call (effect re-run, double close) must not
  // decrement counts that another open dialog still holds.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const el of marked) {
      const mark = inertMarks.get(el);
      if (!mark) continue;
      mark.count -= 1;
      if (mark.count === 0) {
        inertMarks.delete(el);
        if (!mark.wasInert) el.removeAttribute("inert");
      }
    }
  };
}

// Test seam: the number of elements currently held inert by open dialogs.
export function __inertMarkCount(): number {
  return inertMarks.size;
}

// Open dialog containers, oldest first. A surviving dialog is a valid focus destination
// when a dialog closes or unmounts beneath it (CB-F4).
const openDialogs: HTMLElement[] = [];

// Disabled state applies only to form controls, and the browser computes it natively.
// `:disabled` already covers a disabled ancestor <fieldset> (except its first <legend>),
// so no manual inheritance is needed. Links and tabindex elements are never disabled by a
// fieldset (WIP-F1), so they are not passed to :disabled at all.
const FORM_CONTROL_TAG = /^(BUTTON|INPUT|SELECT|TEXTAREA)$/;
function isDisabledEffectively(el: HTMLElement): boolean {
  if (!FORM_CONTROL_TAG.test(el.tagName)) return false;
  return el.matches(":disabled");
}

// Whether an element can receive focus right now: connected, rendered, visible,
// enabled (including fieldset-inherited disabled), not inert (CD-F1).
export function isFocusEligible(el: Element | null | undefined): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (!el.isConnected) return false;
  // The document body is "rendered" and never inert, but it is not a focus destination.
  // A dialog opened with nothing focused records BODY as its trigger; accepting it stranded
  // focus on BODY instead of the page fallback (found by the real-DOM cleanup harness).
  if (el === document.body || el === document.documentElement) return false;
  if (el.closest("[inert]")) return false;
  if (isDisabledEffectively(el)) return false;
  if (el.getClientRects().length === 0) return false;
  // visibility is inherited, so checking the element's computed value covers its ancestors.
  return getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).visibility !== "collapse";
}

// The focus target when a dialog closes. Pure, so the decision is unit-tested.
// Order: a surviving dialog's first eligible control; else the trigger if still eligible;
// else a connected, visible, non-inert page fallback. Never a detached or inert node.
export function chooseFocusTarget(input: {
  trigger: Element | null | undefined;
  survivorFirstControl: HTMLElement | null | undefined;
  pageFallback: HTMLElement | null | undefined;
}): HTMLElement | null {
  if (isFocusEligible(input.survivorFirstControl)) return input.survivorFirstControl;
  if (isFocusEligible(input.trigger)) return input.trigger;
  if (isFocusEligible(input.pageFallback)) return input.pageFallback;
  return null;
}

function firstEligibleIn(container: HTMLElement | null | undefined): HTMLElement | null {
  if (!container) return null;
  const items = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return items.find((el) => isFocusEligible(el)) ?? null;
}

// Restores focus after a dialog closes or unmounts. Does nothing when focus already sits in
// a surviving dialog (no competing cleanup).
function restoreFocusAfterClose(container: HTMLElement, trigger: Element | null) {
  const surviving = openDialogs.filter((d) => d !== container && d.isConnected);
  const active = document.activeElement;
  if (active instanceof HTMLElement && surviving.some((d) => d.contains(active))) return;
  const topSurvivor = surviving[surviving.length - 1];
  const target = chooseFocusTarget({
    trigger,
    survivorFirstControl: firstEligibleIn(topSurvivor),
    pageFallback: document.querySelector<HTMLElement>("#main-content, main, [data-focus-fallback]"),
  });
  if (!target) return;
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: target === document.querySelector("#main-content, main, [data-focus-fallback]") });
}

export function useDialogFocus(open: boolean, containerRef: React.RefObject<HTMLElement | null>) {
  const triggerRef = useRef<Element | null>(null);

  useIsoLayoutEffect(() => {
    if (!open) return;
    triggerRef.current = document.activeElement;

    const container = containerRef.current;
    if (!container) return;
    const root: HTMLElement = container; // narrowed copy for the hoisted key handler below
    const restoreBackground = inertOutside(container);
    openDialogs.push(container);

    // Focus enters the dialog in the SAME task that makes it interactive (this effect also runs the dialogs' Escape handlers' installation).
    // The first-control focus below is deferred a frame, and until it ran, keyboard focus stayed on the element that opened the dialog (a menu
    // item, for example). That element is now inert, but a menu's own handler still sees a key pressed in that gap and swallows Escape
    // (use-dismiss-on-outside-or-escape.ts stops propagation), so the dialog never received it. Landing on the container first closes the gap.
    if (!container.contains(document.activeElement)) container.focus({ preventScroll: true });

    const focusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => el.offsetParent !== null);

    // Set when a Tab key has already placed focus on a dialog control, so the deferred
    // initial focus below never pulls it away from where the person just moved.
    let tabPlacedFocus = false;
    // Deferred one frame: content driven by props (e.g. a typed-confirmation
    // Input that only renders once `requireTypedConfirmation` is true) may
    // not be in the DOM yet on the same tick this effect runs.
    const raf = requestAnimationFrame(() => {
      if (tabPlacedFocus) return;
      // A caller may mark the safe action (e.g. Cancel on a destructive dialog)
      // with data-initial-focus; it wins over DOM order. Otherwise the first control.
      const marked = container.querySelector<HTMLElement>("[data-initial-focus]");
      const first = marked ?? focusable()[0];
      (first ?? container).focus();
    });

    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // Focus sits on the container itself during the handoff above (before the deferred
      // initial focus), so neither edge rule below matches. Enter the dialog explicitly:
      // Shift+Tab to the last control, Tab to the first. Never let it leave to the page.
      const active = document.activeElement;
      if (active === root || !(active instanceof Node && root.contains(active))) {
        e.preventDefault();
        tabPlacedFocus = true;
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    container.addEventListener("keydown", onKeyDown);

    return () => {
      cancelAnimationFrame(raf);
      container.removeEventListener("keydown", onKeyDown);
      restoreBackground();
      const index = openDialogs.indexOf(container);
      if (index >= 0) openDialogs.splice(index, 1);
      // After the commit, not inside it: this cleanup now runs in React's commit (layout phase), and React restores the element that
      // was focused when the commit began (a control inside this closing dialog) once DOM mutations finish. A microtask runs after
      // that restore and before any further input, so the opener reliably gets focus back.
      const trigger = triggerRef.current;
      // If, by then, the page has deliberately put focus somewhere else (e.g. the section that was just created), leave it there.
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body && active.isConnected && !container.contains(active)) return;
        restoreFocusAfterClose(container, trigger);
      });
    };
  }, [open, containerRef]);
}
