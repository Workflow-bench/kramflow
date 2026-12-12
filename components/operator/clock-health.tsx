"use client";

import { Clock, RefreshCw, TriangleAlert } from "lucide-react";
import { Popover } from "@/components/ui/popover";
import { retryLiveClockSync, useLiveClock } from "@/lib/time-reference/use-live-clock";
import type { ClockHealth as Health, ClockSnapshot } from "@/lib/time-reference/reference-clock";
import { cn } from "@/lib/utils";
import { useClockReadout } from "@/lib/use-clock";

// KF-003: compact clock-health disclosure for Run and Remote. Separate from
// ConnectionBadge on purpose — that reports this device's Realtime link;
// this reports how far the shared server-time reference can be trusted.
// One can be healthy while the other isn't.
//
// R1: every label (trigger icon, accessible name, live status, dialog
// heading) comes from the one effective `health` value, so they can't
// disagree. The trigger keeps the same footprint in every state — degraded
// swaps the clock glyph for a warning glyph (a shape change, not only
// colour) instead of adding words, so a warning can't add a header row.

const HEALTH_LABEL: Record<Health, string> = {
  synced: "Clock synced",
  stale: "Clock stale",
  uncertain: "Clock uncertain",
  unsynchronized: "Clock not synced",
};

/** Short form for the extra-wide Remote trigger label. */
const HEALTH_SHORT: Record<Health, string> = {
  synced: "Clock",
  stale: "Stale",
  uncertain: "Uncertain",
  unsynchronized: "Not synced",
};

function formatAge(ageMs: number | null): string {
  if (ageMs === null) return "Not checked successfully yet";
  const s = Math.max(0, Math.round(ageMs / 1000));
  if (s < 60) return "Last good check under a minute ago";
  const m = Math.round(s / 60);
  return `Last good check ${m} min ago`;
}

function formatOffset(snapshot: ClockSnapshot): string {
  const offset = snapshot.deviceOffsetMs;
  if (offset === null) return "Device offset unknown until the first check";
  if (!snapshot.deviceOffsetCurrent) return "This device's clock changed after the last good check; offset unknown until a check succeeds";
  const abs = Math.abs(offset);
  if (abs < 100) return "Estimated device offset: less than 0.1 s";
  const amount = abs < 10_000 ? `${(abs / 1000).toFixed(1)} s` : `${Math.round(abs / 1000)} s`;
  return `Estimated device offset: ${amount} ${offset > 0 ? "ahead of" : "behind"} the server`;
}

/** What the clock is doing right now: checking, or waiting to retry after a failure. */
function activity(snapshot: ClockSnapshot): string | null {
  if (snapshot.syncing) return "Checking now…";
  if (snapshot.retryInMs !== null) {
    const s = Math.max(1, Math.ceil(snapshot.retryInMs / 1000));
    const why = snapshot.lastFailure ? ` (${snapshot.lastFailure})` : "";
    return `Last check failed${why}. Next automatic check in ${s} s.`;
  }
  return null;
}

function limitation(health: Health): string | null {
  if (health === "unsynchronized")
    return "Timers use this device's own clock until a check succeeds, so they may be off if that clock is wrong.";
  if (health === "uncertain")
    return "This device may have slept or had its clock changed, so timers may be off until a check succeeds.";
  if (health === "stale") return "Timers keep running from the last good check, but small drift is possible until a check succeeds.";
  return null;
}

export function ClockHealth({
  className,
  touch = false,
  showTime = false,
}: {
  className?: string;
  /** Remote: 44 px minimum touch target. */
  touch?: boolean;
  /** Run shell: the trigger shows the (corrected) current time, replacing the plain shell clock. */
  showTime?: boolean;
}) {
  const snapshot = useLiveClock();
  const readout = useClockReadout();
  if (!snapshot) return null;
  const health = snapshot.health;
  const label = HEALTH_LABEL[health];
  const quiet = health === "synced";
  const note = limitation(health);
  const doing = activity(snapshot);
  const Icon = quiet ? Clock : TriangleAlert;

  return (
    <div className={cn("shrink-0", className)}>
      {/* Announced only when the effective health changes, never per second. */}
      <span className="sr-only" role="status">
        {label}
      </span>
      <Popover
        align="end"
        label="Clock sync details"
        className="w-72 px-4 py-3"
        trigger={({ open, toggle }) => (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-label={`${label}. Show clock sync details`}
            className={cn(
              // Border is always present (transparent when quiet) so the
              // footprint never changes between states.
              "inline-flex items-center justify-center gap-1.5 rounded-full border px-2.5 text-console-meta cursor-pointer",
              touch ? "h-11 min-w-11 -my-1.5" : showTime ? "h-8 min-w-8 px-1.5 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11" : "h-8 [@media(pointer:coarse)]:h-11",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              quiet ? "border-transparent text-muted-2 hover:text-primary" : "border-status-orange/50 text-status-orange"
            )}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            {showTime ? (
              // Same lg: visibility as the plain shell clock it replaces.
              <span className="hidden lg:inline tnum text-muted-2" aria-hidden="true" title={readout?.describe} data-clock-basis={readout?.basis}>
                {readout?.time}
                {readout?.zone && <span className="ml-1">{readout.zone}</span>}
              </span>
            ) : (
              <span className="hidden xl:inline" aria-hidden="true">
                {HEALTH_SHORT[health]}
              </span>
            )}
          </button>
        )}
      >
        <div className="flex flex-col gap-2 text-console-sm text-primary">
          <p className="font-medium">{label}</p>
          <dl className="flex flex-col gap-1 text-console-meta text-muted">
            <div>
              <dt className="sr-only">Last successful check</dt>
              <dd>{formatAge(snapshot.ageMs)}</dd>
            </div>
            <div>
              <dt className="sr-only">Device clock</dt>
              <dd>{formatOffset(snapshot)}</dd>
            </div>
            <div>
              <dt className="sr-only">Network delay estimate</dt>
              <dd>
                {snapshot.rttMs === null
                  ? "Network delay estimate unavailable"
                  : `Network delay estimate ~${Math.round(snapshot.rttMs / 2)} ms (half the round trip)`}
              </dd>
            </div>
            {doing && (
              <div>
                <dt className="sr-only">Current check</dt>
                <dd>{doing}</dd>
              </div>
            )}
          </dl>
          {note && <p className="text-console-meta text-muted">{note}</p>}
          <button
            type="button"
            onClick={retryLiveClockSync}
            disabled={snapshot.syncing}
            className="self-start inline-flex items-center gap-1.5 rounded-control border border-line px-3 h-9 text-console-sm cursor-pointer hover:bg-card-hover disabled:opacity-60 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", snapshot.syncing && "motion-safe:animate-spin")} strokeWidth={2} aria-hidden="true" />
            {snapshot.syncing ? "Checking…" : "Retry sync"}
          </button>
        </div>
      </Popover>
    </div>
  );
}
