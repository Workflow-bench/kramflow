"use client";

import { WifiOff } from "lucide-react";
import { DEGRADED_POLICY, type DegradedState } from "@/lib/degraded-policy";
import { cn } from "@/lib/utils";

// Inventory KF-252 / KF-253 / KF-255: says out loud that live commands are stopped on this screen, why, what still works and how
// to recover. Quiet when everything is fine. A failed REFRESH is shown without hiding the state already on screen.
export function DegradedBanner({ state, refreshError, compact = false, onRetry }: { state: DegradedState; refreshError: string | null; compact?: boolean; onRetry?: () => void }) {
  if (state.commandsAllowed && !refreshError) return null;
  const stopped = !state.commandsAllowed;
  return (
    <div data-degraded={state.mode} role={stopped ? "alert" : "status"} className={cn("flex flex-col gap-1.5 rounded-control border px-3 py-2.5", stopped ? "border-status-red/40 bg-status-red/10" : "border-status-orange/30 bg-status-orange/10")}>
      <div className="flex items-start gap-2.5">
        <WifiOff className={cn("h-4 w-4 shrink-0 mt-0.5", stopped ? "text-status-red" : "text-status-orange")} strokeWidth={2} aria-hidden="true" />
        <div className="min-w-0">
          <p className={cn("text-console-sm font-medium", stopped ? "text-status-red" : "text-status-orange")}>{stopped ? state.headline : "The last refresh failed"}</p>
          {stopped && state.reasons.map((r) => (
            <p key={r} className="text-console-meta text-muted mt-0.5">{r}</p>
          ))}
          {refreshError && <p className="text-console-meta text-muted mt-0.5">{refreshError}</p>}
          {stopped && !compact && <p className="text-console-meta text-muted-2 mt-1">{state.recovery}</p>}
          {onRetry && (state.mode === "catching-up" || refreshError) && (
            <button type="button" onClick={onRetry} className="mt-1.5 rounded-control border border-line px-2 py-1 text-console-meta text-primary cursor-pointer hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              Read the live state again
            </button>
          )}
        </div>
      </div>
      {stopped && !compact && (
        <details className="text-console-meta text-muted-2">
          <summary className="cursor-pointer text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded">What still works, and what doesn&apos;t</summary>
          <dl className="mt-1.5 flex flex-col gap-1.5">
            {DEGRADED_POLICY.map((p) => (
              <div key={p.heading}>
                <dt className="text-muted">{p.heading}</dt>
                <dd>{p.text}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
