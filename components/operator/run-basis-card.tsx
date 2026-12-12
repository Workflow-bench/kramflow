"use client";

import { useEffect, useState } from "react";
import { useEventId } from "@/lib/event-context";
import { setKnownRunId } from "@/lib/store";
import { describeTimingBasis } from "@/lib/time-language";
import { describeBasis, type PlanBasis } from "@/lib/domain/model";
import type { AmendmentReview } from "@/lib/plan/amendment";
import { cn } from "@/lib/utils";

// Inventory KF-115/117: which plan THIS run follows, whether the plan has moved since, and what that touches. It says
// plainly that the output screens follow the current plan (they are not pinned): a draft edit changes them, and this is
// where that is made visible instead of silent.

interface RunInfo {
  enabled: boolean;
  run: { id: string; basis: PlanBasis; startedAt: string | null } | null;
  drift?: { identical: boolean; review: AmendmentReview };
  outputs?: { note: string };
}

export function RunBasisView({ info }: { info: RunInfo | "unknown" }) {
  if (info === "unknown") return null;
  if (!info.enabled || !info.run) return null; // not recorded (or not running): nothing to say about a run that is not there
  const { run, drift } = info;
  const changed = drift && !drift.identical;
  const critical = !!drift?.review.critical;
  return (
    <div data-run-basis className={cn("flex flex-col gap-1.5 rounded-control border px-3 py-2.5 text-console-sm", critical ? "border-status-orange/30 bg-status-orange/10" : "border-line-soft")}>
      <p className="text-primary font-medium">
        This run follows: {describeBasis(run.basis)}
        {run.basis.kind === "draft" && <span className="text-muted-2 font-normal"> (nothing approved is being followed)</span>}
      </p>
      {changed && drift ? (
        <div data-run-drift>
          <p className={critical ? "text-status-orange" : "text-muted"}>
            The plan has changed since this run started: {drift.review.counts.added} added, {drift.review.counts.removed} removed, {drift.review.counts.moved} moved, {drift.review.counts.changed} edited
            {critical ? ". Some of it touches the cue on air or the next ones." : "."}
          </p>
          {drift.review.affectedCues.length > 0 && (
            <ul className="mt-1 text-console-meta text-muted flex flex-col gap-0.5">
              {drift.review.affectedCues.slice(0, 4).map((c) => (
                <li key={c.id}>
                  {c.inLiveWindow ? "On air / next: " : ""}“{c.name}” · {c.kinds.join(", ")}
                </li>
              ))}
              {drift.review.affectedCues.length > 4 && <li>and {drift.review.affectedCues.length - 4} more</li>}
            </ul>
          )}
          {drift.review.roles.length > 0 && <p className="mt-1 text-console-meta text-muted-2">Affects: {drift.review.roles.join(", ")}. Screens: {drift.review.outputs.join(", ") || "none"}.</p>}
        </div>
      ) : (
        <p className="text-muted-2">The plan is the same as when this run started.</p>
      )}
      <p className="text-console-meta text-muted-2">{describeTimingBasis(run.basis.kind === "issue" ? { kind: "issue", versionNumber: run.basis.versionNumber } : { kind: "draft" })}</p>
      <p className="text-console-meta text-muted-2">{info.outputs?.note ?? "The output screens show the current plan."}</p>
    </div>
  );
}

export function RunBasisCard() {
  const eventId = useEventId();
  const [info, setInfo] = useState<RunInfo | "unknown">("unknown");
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/runs`, { cache: "no-store" });
        const j = (await res.json().catch(() => null)) as (RunInfo & { ok?: boolean }) | null;
        if (cancelled) return;
        setInfo(res.ok && j && j.ok ? j : "unknown"); // an unreadable answer shows nothing rather than a wrong basis
        // The run THIS screen drives, sent with each command so a press against another run is refused. Unreadable = unknown = none sent.
        setKnownRunId(eventId, res.ok && j && j.ok && j.enabled && j.run ? j.run.id : null);
      } catch {
        if (!cancelled) setInfo("unknown");
      }
    }
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [eventId]);
  return <RunBasisView info={info} />;
}
