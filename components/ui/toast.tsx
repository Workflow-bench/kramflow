"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { toastPlacement, visibleToasts } from "@/lib/toast-placement";
import { CheckCircle2, XCircle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UNDO_WINDOW_MS } from "@/lib/cue-delete";

type ToastTone = "success" | "error" | "info";

interface ToastAction {
  label: string;
  onClick: () => void;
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

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const placement = toastPlacement(usePathname());

  const push = useCallback((tone: ToastTone, message: string, action?: ToastAction) => {
    const id = nextId.current++;
    setItems((prev) => [...prev, { id, tone, message, action }]);
    setTimeout(
      () => {
        setItems((prev) => prev.filter((t) => t.id !== id));
      },
      action ? AUTO_DISMISS_WITH_ACTION_MS : AUTO_DISMISS_MS
    );
  }, []);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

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
        className={cn("fixed z-[60] flex flex-col gap-2 pointer-events-none", placement === "top-right" ? "top-16 right-4 max-w-[min(24rem,calc(100vw-2rem))]" : "bottom-6 right-6")}
      >
        <AnimatePresence>
          {visibleToasts(items, placement).map((item) => (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.96 }}
              transition={{ duration: 0.25, ease: "easeOut" }}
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

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
