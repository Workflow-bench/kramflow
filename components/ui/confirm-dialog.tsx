"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Button } from "./button";
import { Input } from "./input";
import { isTopmostOverlay, popOverlay, pushOverlay } from "./overlay-stack";
import { useDialogFocus } from "./use-dialog-focus";

// Overlay registration and the Escape listener are installed with the dialog's DOM (see use-dialog-focus.ts: the commit-to-effect gap).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// The one confirmation dialog used everywhere a single click would
// otherwise mutate shared/live state with no review step. Guardrail weight
// is tier-aware (docs/DESIGN.md's guardrail-tier table, Phase 2 §5 of the
// UX rethink) rather than one fixed style for every destructive action —
// tier 1 (e.g. single queue-item delete) shouldn't reach this component at
// all, since an Undo toast is already the correct-weight guardrail there.
//
//   tone="default"      — non-destructive confirmation (e.g. "Switch session?")
//   tone="danger"        — tier 2/3: outlined danger button
//   tone="danger-solid"  — tier 4: solid danger button, reserved for
//                          requireTypedConfirmation (event delete only)
//
// Phase 7a correction: title/description/shell used `text-subtitle`/
// `text-body`/`rounded-card` — Stage-tier tokens — despite being the
// Operational Product's confirmation surface. Now `text-console-lg`/
// `text-console-sm`/`rounded-panel`, matching Modal's identical fix.

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  /** Extra read-only content shown under the description (for example a checklist of facts). */
  children?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger" | "danger-solid";
  // Optional: callers whose onConfirm does async work can show this instead
  // of leaving the dialog's own confirm button with no in-progress feedback
  // at all (previously true for every caller — Jump, Display Manager,
  // Broadcast Center's emergency/destructive confirms all shared this gap).
  loading?: boolean;
  /** The action cannot be confirmed right now (for example a start with a known blocker). The reason is the caller's to show. */
  confirmDisabled?: boolean;
  // Tier 4 only: the confirm button stays disabled until the operator types
  // this exact value. Reserved for the single highest-consequence action in
  // the product (event delete) — nothing else in the app warrants it.
  requireTypedConfirmation?: { value: string; label: string };
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  loading = false,
  confirmDisabled = false,
  requireTypedConfirmation,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // The title, description and body share ONE scroll region. When (and only when) it overflows (a long event name at enlarged text on a
  // phone, a long checklist) it becomes a named, focusable region in the dialog's Tab cycle, so its whole text can be read and scrolled with
  // the keyboard (Arrow/Page keys); when everything fits it adds no tab stop. Measured by a ResizeObserver, whose callbacks run after layout.
  const regionRef = useRef<HTMLDivElement>(null);
  const [regionScrolls, setRegionScrolls] = useState(false);
  useEffect(() => {
    if (!open || typeof ResizeObserver === "undefined") return;
    const el = regionRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRegionScrolls(el.scrollHeight > el.clientHeight + 1));
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [open, title, description, children, requireTypedConfirmation]);
  const titleId = useId();
  const descriptionId = useId();
  const [typedValue, setTypedValue] = useState("");
  const typedMismatch = requireTypedConfirmation !== undefined && typedValue !== requireTypedConfirmation.value;

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting for a fresh open, not deriving from a prop
    setTypedValue("");
  }, [open]);

  // Initial focus, Tab trap, and focus restoration all come from here now
  // (see its own comment) — it lands on Confirm when there's no typed-
  // confirmation field, and on the Input when there is, matching what this
  // component used to do by hand for the Confirm-button case only.
  useDialogFocus(open, dialogRef);

  const [overlayId] = useState(() => Symbol("confirm-dialog"));

  useIsoLayoutEffect(() => {
    if (!open) return;
    pushOverlay(overlayId);
    return () => popOverlay(overlayId);
  }, [open, overlayId]);

  useIsoLayoutEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !loading && isTopmostOverlay(overlayId)) onCancel();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, loading, onCancel, overlayId]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="presentation"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm px-3 py-3 sm:px-6 sm:py-4"
          onClick={loading ? undefined : onCancel}
        >
          <motion.div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            // Height is bounded to the visible viewport (dynamic units, so mobile browser
            // chrome and zoom are respected). The actions stay put; the title, description
            // and body scroll together, so neither a long title nor a long checklist can
            // push the actions off screen, and nothing is clipped where a keyboard can't reach.
            className="flex w-full max-w-sm max-h-[calc(100dvh-1.5rem)] flex-col rounded-panel bg-card p-4 max-[359px]:px-[16px] sm:max-h-[calc(100dvh-2rem)] sm:p-6 focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              ref={regionRef}
              data-confirm-body
              data-scrolls={regionScrolls ? "" : undefined}
              tabIndex={regionScrolls ? 0 : undefined}
              role={regionScrolls ? "region" : undefined}
              aria-labelledby={regionScrolls ? titleId : undefined}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain break-words -mx-1 px-1 rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
            {/* On a narrow phone with enlarged text the title stops growing at the size where its longest ordinary words still fit. */}
              <h2 id={titleId} className="text-console-lg max-[359px]:[font-size:min(var(--text-console-lg),11.5vw)] text-primary break-words">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="text-console-sm text-muted mt-2">
                {description}
              </p>
            )}
            {children}
            {requireTypedConfirmation && (
              <div className="mt-4">
                <label className="text-console-meta text-muted-2 block mb-1.5">{requireTypedConfirmation.label}</label>
                <Input
                  value={typedValue}
                  onChange={(e) => setTypedValue(e.target.value)}
                  placeholder={requireTypedConfirmation.value}
                  aria-label={requireTypedConfirmation.label}
                />
              </div>
            )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-3 mt-6">
              <Button
                variant={tone === "danger-solid" ? "danger-solid" : tone === "danger" ? "danger" : "primary"}
                size="md"
                className="flex-1 min-w-fit"
                loading={loading}
                disabled={typedMismatch || confirmDisabled}
                onClick={onConfirm}
              >
                {confirmLabel}
              </Button>
              <Button
                variant="ghost"
                size="md"
                className="flex-1 min-w-fit"
                disabled={loading}
                onClick={onCancel}
                // A destructive confirmation opens on the safe action: Enter here
                // cancels, so a reflexive keypress cannot run the change.
                data-initial-focus={tone !== "default" ? "" : undefined}
              >
                {cancelLabel}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// Small state-management helper so call sites don't each hand-roll
// { open, payload } juggling — mirrors the pattern broadcast/page.tsx's
// pendingEmergency already used locally, generalized and reused instead
// of duplicated. `T` is whatever the confirm action needs to know when it
// fires (e.g. which item to jump to).
export function useConfirmDialog<T = void>() {
  const [pending, setPending] = useState<T | null>(null);

  const request = useCallback((value: T) => setPending(value), []);
  const cancel = useCallback(() => setPending(null), []);

  return {
    isOpen: pending !== null,
    pending,
    request,
    cancel,
  };
}
