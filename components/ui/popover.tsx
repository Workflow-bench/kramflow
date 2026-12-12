"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useDismissOnOutsideOrEscape } from "@/lib/use-dismiss-on-outside-or-escape";
import { usePopupPlacement } from "@/lib/nav/use-popup-placement";
import { cn } from "@/lib/utils";

// Canonical Popover — a real gap DESIGN.md flagged (Phase 3 audit): every
// floating-menu need up to now (EventIdentity's event switcher,
// OverflowMenu, HelpMenu) hand-rolled its own open state, outside-click,
// and Escape handling, all converging on the exact same
// rounded-panel/bg-card/border-line/shadow-float/animate-rise shape by
// copying it forward each time. Built on the same
// useDismissOnOutsideOrEscape hook those consumers already share (not
// Radix, despite @radix-ui/react-popover being available in
// package.json) — introducing a second overlay paradigm alongside the
// app's one existing, working, already-accessible dismiss pattern would
// itself be the "duplicate implementation" this component exists to stop.
// Kramflow UI Shell v1 (Phase 4) — first consumers: EventNav's mobile
// menu, SessionPopover.
export function Popover({
  trigger,
  children,
  align = "start",
  className,
  rootClassName,
  label,
  open: controlledOpen,
  onOpenChange,
}: {
  /** Render-prop so the trigger can reflect open state (chevron rotation, aria-expanded). */
  trigger: (state: { open: boolean; toggle: () => void; popupId: string }) => ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  className?: string;
  /** Extra classes for the wrapper that holds the trigger (e.g. `max-w-full` so a long trigger label can truncate). */
  rootClassName?: string;
  /** F11: names the popup. With a label it's a named non-modal dialog;
   *  without one it's a plain disclosure region (e.g. a list of links),
   *  never an unnamed dialog. */
  label?: string;
  /** Optional controlled state (PR #71): a consumer that must keep the popup open while its own work is in flight, or close it
   *  only once the server confirms (the session picker). Uncontrolled when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const popupId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  // Collision-aware: whichever alignment a caller asks for, the popup is kept inside the viewport gutters, flipped when it
  // would run off the bottom, and scrolls inside its own bounds (the real 390px and 320px menus used to extend past the edge).
  usePopupPlacement(open, rootRef, popupRef);
  // A named dialog takes focus on open (APG); a plain disclosure doesn't.
  useEffect(() => {
    if (!open || !label) return;
    const id = setTimeout(
      () => {
        // Content that placed focus itself (the session picker lands on the current session) keeps it.
        if (popupRef.current?.contains(document.activeElement)) return;
        popupRef.current?.querySelector<HTMLElement>("button, a[href], input, [tabindex]:not([tabindex='-1'])")?.focus();
      },
      0
    );
    return () => clearTimeout(id);
  }, [open, label]);
  useDismissOnOutsideOrEscape(rootRef, open, (reason) => {
    setOpen(false);
    // Return focus to whatever opened it (the trigger is the root's first
    // focusable element) so Escape never drops keyboard focus.
    if (reason === "escape") rootRef.current?.querySelector<HTMLElement>("button, a, [tabindex]")?.focus();
  });

  return (
    <div className={cn("relative inline-block", rootClassName)} ref={rootRef}>
      {trigger({ open, toggle: () => setOpen(!open), popupId })}
      {open && (
        <div
          ref={popupRef}
          id={popupId}
          role={label ? "dialog" : undefined}
          aria-label={label}
          className={cn(
            "absolute top-full z-30 mt-1.5 rounded-panel bg-card border border-line shadow-float py-1 motion-safe:animate-rise",
            align === "start" ? "left-0" : "right-0",
            className
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}
