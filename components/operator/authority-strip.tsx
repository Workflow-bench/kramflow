"use client";

import { Lock, Unlock, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AuthorityView } from "@/lib/control-authority";

// The persistent "who may drive the show" row for Run and Remote (KF-130/131/132). One component, two
// densities. It only describes and offers actions; the server decides every command.
//
// Honesty: "unknown" is its own look (never green), a name appears only when the claim record names the
// holder's exact device, and a late or lapsed heartbeat is said out loud.

export function ControlAuthorityStrip({
  view,
  busy,
  compact = false,
  onTakeControl,
  onRelease,
  onTakeOver,
  onAsk,
  onHandOff,
  onDismissRequest,
  className,
}: {
  view: AuthorityView;
  /** A claim, release or hand-off is in flight. */
  busy: boolean;
  compact?: boolean;
  onTakeControl: () => void;
  onRelease: () => void;
  onTakeOver: () => void;
  onAsk: () => void;
  onHandOff: (toClientId: string) => void;
  onDismissRequest: () => void;
  className?: string;
}) {
  const box = "flex flex-col gap-2 rounded-control border px-3 py-2.5";
  const link = "inline-flex min-h-6 items-center text-console-meta underline underline-offset-2 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 disabled:cursor-not-allowed";

  if (view.kind === "read-only") {
    return (
      <div data-authority="read-only" className={cn(box, "border-line-soft flex-row items-center gap-2.5", className)}>
        <Lock className="h-4 w-4 text-muted-2 shrink-0" strokeWidth={2} />
        <p className="text-console-sm text-muted-2">You can watch the show but not run it ({view.role} access). Ask the event owner for a caller or controller role.</p>
      </div>
    );
  }

  if (view.kind === "unknown") {
    return (
      <div data-authority="unknown" role="status" className={cn(box, "border-status-orange/30 bg-status-orange/10 flex-row items-start gap-2.5", className)}>
        <WifiOff className="h-4 w-4 text-status-orange shrink-0 mt-0.5" strokeWidth={2} />
        <div className="min-w-0">
          <p className="text-console-sm font-medium text-status-orange">Control status unknown</p>
          <p className="text-console-meta text-status-orange/80 mt-0.5">
            {view.reason === "loading" ? "Still reading the show state." : "This screen is not receiving live updates, so it cannot tell who has control."} Don&apos;t rely on it until it reconnects.
          </p>
        </div>
      </div>
    );
  }

  if (view.kind === "mine") {
    const late = view.health === "late" || view.health === "stale";
    const unverified = view.health === "unverified";
    return (
      <div data-authority="mine" className={cn(box, late ? "border-status-orange/30 bg-status-orange/10" : "border-status-green/25 bg-status-green/6", className)}>
        <div className="flex items-center gap-2.5">
          <Lock className={cn("h-4 w-4 shrink-0", late ? "text-status-orange" : "text-status-green")} strokeWidth={2} />
          <p role="status" className={cn("text-console-sm font-medium flex-1 min-w-0", late ? "text-status-orange" : "text-status-green")}>
            {late ? "You have control, but renewal is late" : "You have control"}
          </p>
          <button type="button" disabled={busy} onClick={onRelease} className={cn(link, "text-muted-2 hover:text-primary")}>
            {busy ? "Working…" : "Release"}
          </button>
        </div>
        {!compact && (
          <p className="text-console-meta text-muted-2">
            {unverified
              ? "This device · renewal age can't be checked: this device's clock isn't synced with the server. The server still decides every command."
              : `This device · last renewed ${view.ageSeconds}s ago${view.expiresInSeconds !== null ? `; lapses in ${view.expiresInSeconds}s if not renewed` : ""}${late ? ". Check your connection: if renewals stop, the lease lapses and others can take it." : "."}`}
          </p>
        )}
        {view.request && (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-control border border-line bg-raised/60 px-2.5 py-2">
            <p className="text-console-sm text-primary flex-1 min-w-[min(10rem,100%)]">
              {view.request.name ?? "Another operator"} asks for control.
            </p>
            <Button variant="secondary" size="sm" onClick={() => onHandOff(view.request!.fromClientId)} loading={busy}>
              Hand over
            </Button>
            <button type="button" onClick={onDismissRequest} className={cn(link, "text-muted-2 hover:text-primary")}>
              Keep control
            </button>
          </div>
        )}
      </div>
    );
  }

  if (view.kind === "other") {
    const lapsed = view.claimableWithoutForce;
    return (
      <div data-authority={lapsed ? "lapsed" : "other"} className={cn(box, "border-status-orange/30 bg-status-orange/10", className)}>
        <div className="flex items-start gap-2.5">
          <Lock className="h-4 w-4 text-status-orange shrink-0 mt-0.5" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <p role="status" className="text-console-sm font-medium text-status-orange">
              {lapsed ? `${view.holderLabel}'s control has lapsed` : `${view.holderLabel} has control`}
            </p>
            <p className="text-console-meta text-status-orange/80 mt-0.5">
              {view.deviceLabel} · {view.health === "unverified" ? "renewal age can't be checked: this device's clock isn't synced with the server." : lapsed ? `no renewal for ${view.ageSeconds}s. You can take control now.` : view.health === "late" ? `renewal is late (${view.ageSeconds}s). They may be offline.` : `renewed ${view.ageSeconds}s ago${view.expiresInSeconds !== null ? `; lapses in ${view.expiresInSeconds}s without renewal` : ""}.`}
              {!compact && !lapsed && " Next, Previous and Hold won't respond until you take over."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lapsed ? (
            <Button variant="primary" size="sm" className="flex-1" onClick={onTakeControl} loading={busy}>
              Take Control
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="sm" className="flex-1" onClick={onAsk} disabled={busy || view.iRequested}>
                {view.iRequested ? "Asked. Waiting for them" : "Ask for control"}
              </Button>
              <Button variant="warning" size="sm" className="flex-1" onClick={onTakeOver} disabled={busy}>
                Take Over…
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }

  // none
  return (
    <div data-authority="none" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2.5 rounded-control border border-line bg-raised/60 px-3 py-2.5", className)}>
      <div className="flex items-start gap-2.5 min-w-[min(11rem,100%)] flex-1">
        <Unlock className="h-4 w-4 text-muted-2 shrink-0 mt-0.5" strokeWidth={2} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p role="status" className="text-console-sm font-medium text-primary">No one has control</p>
          {!compact && <p className="text-console-meta text-muted-2 mt-0.5 [@media(max-height:700px)]:hidden">Claim control so other operators can&apos;t override your cues. They can still take over.</p>}
        </div>
      </div>
      <Button variant="primary" size="sm" className="shrink-0" onClick={onTakeControl} loading={busy} disabled={busy}>
        Take Control
      </Button>
    </div>
  );
}
