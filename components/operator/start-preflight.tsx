"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, CircleHelp, TriangleAlert } from "lucide-react";
import { buildStartPreflight, type PreflightInput, type PreflightTone } from "@/lib/preflight";
import { computeSessionReadiness } from "@/lib/readiness";
import { useShowNeeds } from "@/lib/show-needs";
import { analyzeSchedule } from "@/lib/schedule-checks";
import { getDisplayStatus } from "@/lib/display-engine/use-register-display";
import { useUnresolvedCommands } from "@/lib/store";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";
import type { DisplayInstance } from "@/lib/display-engine/types";
import type { Session } from "@/lib/types";
import { cn } from "@/lib/utils";

// Inventory KF-139. Rendered inside the Start confirmation, so it mounts (and
// does its one read-only plan lookup) only while that dialog is open. Lists
// what the app can see about the start; it is not a readiness certificate.

type PlanState = PreflightInput["plan"];

function usePlanState(eventId: string): PlanState {
  const [plan, setPlan] = useState<PlanState>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/issues`, { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !body?.ok) return setPlan({ status: "unknown", latestVersion: null });
        const latest = (body.issues?.[0]?.versionNumber ?? null) as number | null;
        const status = body.basis?.status as string | undefined;
        setPlan(
          status === "matches" || status === "changed" ? { status, latestVersion: latest } : status === "none" ? { status: "none", latestVersion: null } : { status: "unknown", latestVersion: null }
        );
      } catch {
        if (!cancelled) setPlan({ status: "unknown", latestVersion: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);
  return plan;
}

function useRunState(eventId: string): PreflightInput["run"] {
  const [run, setRun] = useState<PreflightInput["run"]>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/runs`, { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !body?.ok) return setRun(null);
        setRun({ enabled: !!body.enabled, running: !!body.run });
      } catch {
        if (!cancelled) setRun(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);
  return run;
}

const ICON: Record<PreflightTone, typeof Check> = { ok: Check, attention: TriangleAlert, unknown: CircleHelp };
const WORD: Record<PreflightTone, string> = { ok: "OK", attention: "Check", unknown: "Unknown" };

export function StartPreflight({
  eventId,
  session,
  registry,
  control,
  onBlockers,
}: {
  eventId: string;
  session: Session;
  registry: Record<string, DisplayInstance>;
  control: PreflightInput["control"];
  /** Told what stops this start (empty = nothing known). The dialog uses it to disable Start. */
  onBlockers?: (blockers: string[]) => void;
}) {
  const clock = useLiveClock();
  const plan = usePlanState(eventId);
  const run = useRunState(eventId);
  const unresolved = useUnresolvedCommands().list.length;
  const showNeeds = useShowNeeds();
  const needs: PreflightInput["needs"] = useMemo(
    () => (showNeeds.status === "loading" ? null : showNeeds.status === "ready" ? (showNeeds.recorded === 0 ? { status: "none" as const } : { status: "known" as const, blocking: showNeeds.blocking, unknown: showNeeds.unknown, stale: showNeeds.stale, titles: showNeeds.imminent.map((b) => b.title) }) : { status: "unavailable" as const }),
    [showNeeds]
  );
  // Display health is judged at the moment the dialog opened; it mounts only while open.
  const [now] = useState(() => Date.now());
  const result = useMemo(() => {
    const displays = Object.values(registry);
    const online = displays.filter((d) => getDisplayStatus(d, now) === "online").length;
    // The display check is shown as its own line, so drop it from the problems list.
    const problems = computeSessionReadiness(session, registry)
      .filter((c) => c.id !== "displays")
      .map((c) => c.detail);
    let schedule: PreflightInput["schedule"] = null;
    try {
      const r = analyzeSchedule({
        cues: session.items.map((p) => ({
          id: p.id,
          name: p.title,
          order: p.order,
          type: p.type,
          partitionId: p.partitionId,
          timeIsComputed: p.timeIsComputed,
          start: p.scheduledStart,
          end: p.scheduledEnd,
          durationMinutes: p.durationMinutes,
          auditoriumId: p.auditoriumId,
        })),
        partitions: session.partitions.map((p) => ({ id: p.id, label: p.label, startTime: p.startTime })),
      });
      if (r.inputs === "consistent") schedule = { review: r.reviewCount, info: r.infoCount, unchecked: r.uncheckedCueIds.length };
    } catch {
      schedule = null;
    }
    return buildStartPreflight({
      session: { eventName: session.eventName, dayLabel: session.dayLabel, sessionLabel: session.sessionLabel, cueCount: session.items.length },
      control,
      clockHealth: clock?.health ?? null,
      plan,
      outputs: { total: displays.length, online },
      problems,
      schedule,
      run,
      unresolvedCommands: unresolved,
      needs,
    });
  }, [session, registry, control, clock?.health, plan, now, run, unresolved, needs]);
  useEffect(() => {
    onBlockers?.(result.blockers);
  }, [result.blockers.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mt-4" aria-label="Start checks">
      {result.blockers.length > 0 && (
        <div role="alert" data-start-blockers className="mb-3 rounded-control border border-status-red/30 bg-status-red/10 px-3 py-2 text-console-sm text-status-red">
          <p className="font-medium">Can&apos;t start yet</p>
          <ul className="list-disc pl-5">
            {result.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      <ul className="flex flex-col gap-1.5">
        {result.lines.map((l) => {
          const Icon = ICON[l.tone];
          return (
            <li key={l.id} className="flex items-start gap-2 text-console-sm">
              <Icon
                className={cn("h-3.5 w-3.5 mt-0.5 shrink-0", l.tone === "attention" ? "text-status-orange" : "text-muted-2")}
                strokeWidth={2}
                aria-hidden="true"
              />
              <span>
                <span className="sr-only">{WORD[l.tone]}: </span>
                <span className="text-muted-2">{l.label}: </span>
                <span className="text-primary">{l.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-console-meta text-muted-2">
        This lists what the app can check. It doesn&apos;t replace your own readiness checks, and no check here means the show is ready.
      </p>
    </div>
  );
}
