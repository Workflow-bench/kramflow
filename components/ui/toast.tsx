"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { chooseCorner, toastPlacement, visibleToasts, type ToastCorner } from "@/lib/toast-placement";
import { CheckCircle2, XCircle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UNDO_WINDOW_MS } from "@/lib/cue-delete";

type ToastTone = "success" | "error" | "info";

interface ToastAction {
  label: string;
  onClick: () => void;
  /** The pointer or keyboard focus is on the toast: the clock for this toast is stopped. An action whose own deadline must stay in step with the toast uses these. */
  onPause?: () => void;
  /** Pointer and focus have left: the clock runs again from what was left. */
  onResume?: () => void;
}

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  action?: ToastAction;
}

interface ToastContextValue {
  success: (message: string, action?: ToastAction) => void;
  error: (message: string, action?: ToastAction) => void;
  info: (message: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const AUTO_DISMISS_MS = 3500;
// Longer window when there's an action (e.g. "Undo") to actually click —
// 3.5s is enough to read a message, not enough to read it, decide, and act.
// Shared with the cue delete (lib/cue-delete.ts), which sends its DELETE only after this window closes.
const AUTO_DISMISS_WITH_ACTION_MS = UNDO_WINDOW_MS;

// What a notification must not cover. The shell header's links, buttons and menus, and the Run controls that carry these marks.
const CLEARANCE = 14;
const CRITICAL_SELECTOR = "[data-critical-control], [data-authority], [data-unresolved-list], [data-shell-header] :is(a, button, select, input)";

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const placement = toastPlacement(usePathname());
  // Where the stack sits on a caller screen: top right under the header, unless that would cover a critical control (see lib/toast-placement.ts).
  const regionRef = useRef<HTMLDivElement>(null);
  const [corner, setCorner] = useState<ToastCorner>("top-right");
  const [topInset, setTopInset] = useState(64);

  // One clock per toast, kept here and not in the visible element, so a toast the stack cap hides still expires and one that is paused keeps exactly what was left.
  const clocks = useRef(new Map<number, { timer: ReturnType<typeof setTimeout> | null; left: number; startedAt: number; action?: ToastAction }>());

  const remove = useCallback((id: number) => {
    const c = clocks.current.get(id);
    if (c?.timer) clearTimeout(c.timer);
    clocks.current.delete(id);
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const arm = useCallback((id: number) => {
    const c = clocks.current.get(id);
    if (!c) return;
    c.startedAt = Date.now();
    c.timer = setTimeout(() => remove(id), c.left);
  }, [remove]);

  const push = useCallback((tone: ToastTone, message: string, action?: ToastAction) => {
    const id = nextId.current++;
    setItems((prev) => [...prev, { id, tone, message, action }]);
    clocks.current.set(id, { timer: null, left: action ? AUTO_DISMISS_WITH_ACTION_MS : AUTO_DISMISS_MS, startedAt: Date.now(), action });
    arm(id);
  }, [arm]);

  const pause = useCallback((id: number) => {
    const c = clocks.current.get(id);
    if (!c || !c.timer) return;
    clearTimeout(c.timer);
    c.timer = null;
    c.left = Math.max(0, c.left - (Date.now() - c.startedAt));
    c.action?.onPause?.();
  }, []);

  const resume = useCallback((id: number) => {
    const c = clocks.current.get(id);
    if (!c || c.timer) return;
    arm(id);
    c.action?.onResume?.();
  }, [arm]);

  const dismiss = remove;

  const relocate = useCallback(() => {
    const el = regionRef.current;
    if (placement !== "top-right" || !el || !el.firstElementChild) return;
    const r = el.getBoundingClientRect();
    const header = document.querySelector("[data-shell-header]");
    const top = Math.round((header?.getBoundingClientRect().bottom ?? 56) + 8);
    const critical = [...document.querySelectorAll(CRITICAL_SELECTOR)]
      .map((e) => e.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.height > 0)
      // Inflated by the distance a message travels while it slides in, so it is clear of the control the whole time and not merely at rest.
      .map((b) => ({ left: b.left - CLEARANCE, top: b.top - CLEARANCE, right: b.right + CLEARANCE, bottom: b.bottom + CLEARANCE }));
    setTopInset(top);
    setCorner((prev) => chooseCorner(prev, { w: r.width, h: r.height }, { w: window.innerWidth, h: window.innerHeight }, { top, side: 16, bottom: 24 }, critical));
  }, [placement]);
  useLayoutEffect(() => { relocate(); }, [relocate, items]);
  const shown = items.length > 0;
  useEffect(() => {
    if (!shown || placement !== "top-right") return;
    // The controls move while a message is up (a warning appears, the column scrolls, the window resizes): look again every frame while any message is shown. A few rectangles; it only renders when the corner changes.
    let frame = 0;
    const loop = () => { relocate(); frame = requestAnimationFrame(loop); };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [shown, placement, relocate]);

  const value: ToastContextValue = {
    success: (message: string, action?: ToastAction) => push("success", message, action),
    error: (message: string, action?: ToastAction) => push("error", message, action),
    info: (message: string, action?: ToastAction) => push("info", message, action),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* role=status + aria-live=polite: a toast's content previously had no
          live-region semantics, so a screen-reader user only ever learned of
          one by its on-screen appearance (Codex B003 review, B003-S3 —
          "use an appropriately scoped accessible announcement rather than
          asserting screen-reader feedback from appearance alone"). Polite,
          not assertive: a toast is informational feedback (e.g. a failed
          dismiss), not urgent enough to interrupt whatever the user is
          already doing. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-toast-region={placement}
        data-toast-corner={placement === "top-right" ? corner : "bottom-right"}
        ref={regionRef}
        style={placement === "top-right" && corner.startsWith("top") ? { top: topInset } : undefined}
        className={cn(
          "fixed z-[60] flex flex-col gap-2 pointer-events-none",
          placement === "top-right"
            ? cn("max-w-[min(24rem,calc(100vw-2rem))]", corner === "top-right" && "right-4", corner === "top-left" && "left-4", corner === "bottom-left" && "left-4 bottom-6", corner === "bottom-right" && "right-4 bottom-6")
            : "bottom-6 right-6"
        )}
      >
        <AnimatePresence>
          {visibleToasts(items, placement, (t) => Boolean(t.action)).map((item) => (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.96 }}
              transition={{ duration: 0.25, ease: "easeOut" }}
              // Hover or keyboard focus on a toast with an action stops its clock (and the action's own deadline), so reading it and reaching for the button never races the timer.
              onMouseEnter={item.action ? () => pause(item.id) : undefined}
              onMouseLeave={item.action ? () => resume(item.id) : undefined}
              onFocusCapture={item.action ? () => pause(item.id) : undefined}
              onBlurCapture={item.action ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resume(item.id); } : undefined}
              className={cn(
                // Material, same reasoning as select.tsx's dropdown — a
                // transient layer floating over whatever page it interrupts,
                // no scrim.
                "pointer-events-auto flex items-center gap-2.5 rounded-panel bg-card/90 backdrop-blur-xl px-4 py-3 text-console-sm shadow-lg border",
                item.tone === "success" && "border-status-green/20",
                item.tone === "error" && "border-status-red/20",
                item.tone === "info" && "border-status-blue/20"
              )}
            >
              {item.tone === "success" && <CheckCircle2 className="h-4 w-4 text-status-green shrink-0" strokeWidth={2} />}
              {item.tone === "error" && <XCircle className="h-4 w-4 text-status-red shrink-0" strokeWidth={2} />}
              {item.tone === "info" && <Info className="h-4 w-4 text-status-blue shrink-0" strokeWidth={2} />}
              <span className={cn("text-primary [overflow-wrap:anywhere]", placement === "top-right" && "line-clamp-2")}>{item.message}</span>
              {item.action && (
                // Button-weight, not a text link — this is the deliberate
                // choice for single-item delete's Undo (docs/DESIGN.md's
                // guardrail-tier table): a confirm dialog no longer
                // precedes that action, so this toast's action is the
                // *entire* guardrail and has to read as one, not as
                // incidental toast chrome.
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    item.action?.onClick();
                    dismiss(item.id);
                  }}
                  className="ml-1 shrink-0 focus-visible:ring-offset-card"
                >
                  {item.action.label}
                </Button>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

/** The toasts when a provider is mounted, otherwise null (for components that also work without one and keep their own inline message). */
export function useOptionalToast(): ToastContextValue | null {
  return useContext(ToastContext);
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
