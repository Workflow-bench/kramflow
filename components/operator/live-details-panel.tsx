"use client";

import { useEffect, useMemo, useState } from "react";
import { effectiveNotes, getLive, getNext, getOnDeck, driftMinutes, type LiveState, type Program, type Session } from "@/lib/types";
import {
  computeRundownProjection,
  computeSessionTimingReport,
  countdownSeverity,
  driftSeverity,
  formatClockTime,
  formatMinutes,
} from "@/lib/timing";
import { useEventStore } from "@/lib/store";
import { useEventClock, useEventId, useEventTimezone } from "@/lib/event-context";
import { BASELINE_LABEL, describeVariance, VARIANCE_LEGEND } from "@/lib/time-language";
import { useLiveCountdown } from "@/lib/use-countdown";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";
import { formatClock } from "@/lib/display-engine/use-display-timer";
import { supabaseBrowser } from "@/lib/supabase/client";
import { ProgressBar } from "@/components/ui/progress-bar";
import { OperationalStatus } from "@/components/ui/operational-status";
import { SectionLabel } from "@/components/ui/section-label";
import { RunPosition } from "./run-position";
import { TimeCorrectionControl } from "./time-correction-control";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

export function LiveDetailsPanel({
  session,
  hideNotes = false,
  compact = false,
}: {
  session: Session;
  /** Notes renders separately via <LiveNotes> further down the page instead
   *  of inline here — see operator/page.tsx's ordering comments. */
  hideNotes?: boolean;
  /** F01 (2026-10 review): constrained layouts (tablet column, phone) put
   *  ownership + transport directly after the timer, so Next/On deck moves
   *  out (rendered via <LiveRunPosition> after Controls) and spacing
   *  tightens. Wide desktop keeps the full panel. */
  compact?: boolean;
}) {
  const { state } = useEventStore();
  const live = getLive(session, state);
  const next = getNext(session, state);
  const onDeck = getOnDeck(session, state);
  const progress = state.progressBySession[state.activeSessionId];
  const currentOrder = progress?.currentOrder ?? null;
  const countdown = useLiveCountdown(progress?.startedAt ?? null, live?.durationMinutes ?? 0, state.pausedAt);
  const isFinished = currentOrder !== null && currentOrder > session.items.length;
  // EXPECTED_START(next item) = PLANNED_START(next item) + current drift —
  // see lib/timing.ts's module doc. The same one number applies uniformly
  // to every not-yet-reached item ("if current drift persists"), so Next
  // needs nothing more than the live item's own drift, already computed.
  const tz = useEventTimezone();
  const currentDriftMinutes = live ? driftMinutes(live, state, tz) : null;

  if (isFinished) return <SessionSummary session={session} state={state} />;

  if (currentOrder === null || !live) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-1.5">
        <p className="text-console-sm text-muted-2">Press Start to begin the program.</p>
        {currentOrder === null && <ProjectedFinishLine session={session} state={state} />}
      </div>
    );
  }

  const severity = countdownSeverity(countdown.remainingSeconds, countdown.isOverrun);

  return (
    <div className="flex flex-col h-full">
      {/* Kramflow UI Shell v2 (Phase 5): the live item is the operational
          center of this screen, not a card among cards — Phase 5's explicit
          direction is to reserve glass/boxed-surface treatment for
          functional chrome (nav, toolbar, popover, sheet) and let Console
          *content* read through typography, spacing, and restrained
          semantic color instead. This block is deliberately unboxed: no
          border, no glass-panel fill — just the column's own padding
          (operator/page.tsx) giving it room to be the thing the eye lands
          on first. See DESIGN.md's Materials section for the corrected
          glass-panel scope this supersedes. */}
      <div className="flex items-center gap-2">
        {/* A bare status-green dot when genuinely live (matches the
            documented show-state vocabulary — DESIGN.md's Live Operations
            table already specs "Ready / live: status-green, bare dot," this
            was simply never applied here) — the one glance-able cue that
            was previously missing entirely: "Live Now" as a label reads the
            same whether the show is running or not. */}
        {!state.pausedAt && (
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-green shrink-0" />
        )}
        <SectionLabel className={cn(!state.pausedAt && "text-status-green")}>Live Now</SectionLabel>
        {state.pausedAt && <OperationalStatus kind="hold" />}
      </div>

      {/* aria-live: an operator using a screen reader hears the live item
          change without needing to re-scan the page — the brief's own
          "screen-reader relationship between current/next/on-deck"
          requirement, previously unaddressed. aria-atomic=false so only the
          part that actually changed (title, or the countdown ticking) is
          announced, not the whole block every second. */}
      {/* Only the identity block is a live region. The countdown used to sit
          inside it too, which made screen readers announce every second. */}
      <div aria-live="polite" aria-atomic="true">
        {live.kicker && <p className="text-console-meta text-muted-2 mt-3">{live.kicker}</p>}
        <p className="text-console-lg font-semibold text-primary mt-1 break-words">{live.title}</p>
        {live.presenter && <p className="text-console-sm text-muted mt-2">{live.presenter}</p>}
      </div>
      <div>
        <DriftLine program={live} state={state} />
        {!compact && <ProjectedFinishLine session={session} state={state} />}

        {live.type === "item" && live.durationMinutes > 0 && (
          <div className={compact ? "mt-3" : "mt-6 sm:mt-8"}>
            <p
              className={cn(
                // Smaller clock on short screens (≤700px tall) to keep the
                // transport above the fold; still the largest text in view.
                "min-w-0 [overflow-wrap:anywhere] text-console-headline [@media(max-height:700px)]:text-[3rem] [@media(max-height:700px)]:leading-none tabular-nums transition-colors duration-200",
                severity === "overrun" ? "text-status-red" : severity === "approaching" ? "text-status-orange" : "text-primary"
              )}
            >
              {countdown.isOverrun ? "+" : ""}
              {formatClock(countdown.remainingSeconds)}
            </p>
            <div className={compact ? "mt-2" : "mt-3"}>
              <ProgressBar
                fraction={countdown.fraction}
                tone={state.pausedAt ? "orange" : severity === "overrun" ? "red" : severity === "approaching" ? "orange" : "green"}
              />
            </div>
            <p className={cn("text-console-meta text-muted", compact ? "mt-1" : "mt-2")}>
              {state.pausedAt ? "On hold · " : ""}
              {countdown.isOverrun ? "over" : "remaining"}
            </p>
            <div className={compact ? "mt-2" : "mt-4"}>
              <TimeCorrectionControl dense={compact} />
            </div>
          </div>
        )}
      </div>

      {!compact && <RunPosition next={next} onDeck={onDeck} currentDriftMinutes={currentDriftMinutes} />}

      {!hideNotes && !compact && (
        <div className="mt-10 flex-1 flex flex-col min-h-0">
          <LiveNotesFields session={session} />
        </div>
      )}
    </div>
  );
}

// The notes editor itself, factored out so mobile can place it in a
// different scroll position (<LiveNotes>, below) from the rest of Live Now
// without a second, drifting copy of the save logic.
function LiveNotesFields({ session }: { session: Session }) {
  const { state, setNotes } = useEventStore();
  const toast = useToast();
  const live = getLive(session, state);
  const [saving, setSaving] = useState(false);

  // Controlled + an explicit Save button, not save-on-blur — a stray click
  // away from the textarea (switching panels, clicking a control) used to
  // silently commit whatever was typed, with no review step.
  //
  // Must seed/track against effectiveNotes (the notesOverrides-aware
  // helper), not the raw live.notes field — live.notes is only the static
  // cue-sheet value. Using the raw field meant this editor never showed a
  // saved override (the operator's own prior edit, or one saved from
  // /remote), even though every TV display correctly renders it via
  // effectiveNotes() — the operator was the one person who couldn't see
  // what was actually live, and typing from that stale blank baseline would
  // silently clobber the real note on Save.
  const liveNotes = live ? effectiveNotes(state, live) : "";
  const [draft, setDraft] = useState(liveNotes);
  // Reset the draft whenever the live item or its stored notes change —
  // done during render (React's documented "adjusting state when a prop
  // changes" pattern) rather than in a useEffect, which would run an
  // extra render-after-commit cycle for what's really a synchronous
  // derivation.
  const notesKey = `${live?.id ?? ""}:${liveNotes}`;
  const [trackedNotesKey, setTrackedNotesKey] = useState(notesKey);
  if (notesKey !== trackedNotesKey) {
    setTrackedNotesKey(notesKey);
    setDraft(liveNotes);
  }

  if (!live) return null;
  const dirty = draft !== liveNotes;

  async function handleSave() {
    if (!live) return;
    setSaving(true);
    try {
      const ok = await setNotes(live.id, draft);
      if (!ok) toast.error("Couldn't save notes. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="flex items-center justify-between">
        <SectionLabel>Notes</SectionLabel>
        {dirty && (
          <Button variant="primary" size="sm" onClick={handleSave} loading={saving}>
            Save
          </Button>
        )}
      </div>
      <Textarea
        key={live.id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Stage notes: cues, mic setup, entrances…"
        aria-label="Stage notes"
        className="mt-3 flex-1 min-h-24 bg-card resize-none"
      />
    </>
  );
}

// Next / On deck on its own, for compact layouts that place it after the
// transport controls (see LiveDetailsPanel's `compact`).
export function LiveRunPosition({ session }: { session: Session }) {
  const { state } = useEventStore();
  const tz = useEventTimezone();
  const live = getLive(session, state);
  const currentOrder = state.progressBySession[state.activeSessionId]?.currentOrder ?? null;
  if (currentOrder === null || !live || currentOrder > session.items.length) return null;
  return (
    <div>
      <ProjectedFinishLine session={session} state={state} />
      <RunPosition
        next={getNext(session, state)}
        onDeck={getOnDeck(session, state)}
        currentDriftMinutes={driftMinutes(live, state, tz)}
      />
    </div>
  );
}

// Mobile-only placement of the notes editor, positioned lower on the page
// (see operator/page.tsx) than Live Now's other content — see this file's
// LiveDetailsPanel hideNotes prop comment.
export function LiveNotes({ session }: { session: Session }) {
  return (
    <div className="flex flex-col">
      <LiveNotesFields session={session} />
    </div>
  );
}

// "Are we ahead or behind" for the item that's actually live right now —
// the one glance-able timing question an operator under pressure needs an
// answer to. Silent (renders nothing) whenever the comparison isn't
// meaningful: no scheduled time on this item, or it hasn't really gone
// live yet (item_actuals only gets written by the real /api/live path —
// Rehearsal never touches it, so this never shows a rehearsal run as
// "12m behind" against the real schedule).
function DriftLine({ program, state }: { program: Program; state: LiveState }) {
  const tz = useEventTimezone();
  const drift = driftMinutes(program, state, tz);
  if (drift === null) return null;

  const severity = driftSeverity(drift);
  if (severity === "on-schedule") {
    return <p className="text-console-meta text-muted-2 mt-2">{describeVariance(0, "schedule")}</p>;
  }
  const behind = drift > 0;
  // ±10s reads identically to ±4m today (both just "mild," same weight as
  // the pre-existing single-tier treatment) — severity === "significant"
  // (the ≥5min line, same one lib/timing.ts's Presenter-timer-derived
  // threshold uses) is the one case this phase's own instruction called
  // out: "do not make ±10 seconds visually equivalent to +20 minutes."
  // Wording and sign come from lib/time-language.ts (+ = later, - = earlier), and the baseline is named.
  return (
    <p
      title={`Measured against the planned start (${BASELINE_LABEL.planned}). ${VARIANCE_LEGEND}`}
      className={cn(
        "text-console-meta mt-2 tabular-nums",
        severity === "significant"
          ? behind
            ? "text-status-red font-medium"
            : "text-status-blue font-medium"
          : behind
            ? "text-status-orange"
            : "text-status-blue"
      )}
    >
      {describeVariance(drift, "schedule")}
    </p>
  );
}

// Whole-rundown projection — "what does the current drift mean for the
// REST of the session," the gap plain per-item drift (above) doesn't
// answer. One canonical computation (lib/timing.ts's
// computeRundownProjection), shared with the post-event report so the two
// can never calculate this differently. Recomputed every 30s, not every
// second — formatClockTime only shows hour:minute, so finer-grained
// updates would just be wasted renders, not any real added precision.
function ProjectedFinishLine({ session, state }: { session: Session; state: LiveState }) {
  const { timezone: tz, timeFormat } = useEventClock();
  // KF-003: the shared server-time reference (same "now" as the countdown),
  // bucketed to 30 s so the projection is recomputed at the old cadence.
  const clock = useLiveClock();
  const bucketMs = clock ? Math.floor(clock.nowMs / 30_000) * 30_000 : null;
  const projection = useMemo(
    () => (bucketMs === null ? null : computeRundownProjection(session, state, new Date(bucketMs), tz)),
    [session, state, bucketMs, tz]
  );
  if (!projection) return null;

  if (projection.finish.kind === "unavailable") {
    // "finished" is handled by SessionSummary taking over the whole panel;
    // "not-started" has nothing to extrapolate from yet — both render
    // nothing here rather than an empty/confusing line.
    if (projection.finish.reason !== "replaying-earlier-item") return null;
    return <p className="text-console-meta text-muted-2 mt-1">Replaying an earlier item, projection paused</p>;
  }

  const label = projection.finish.kind === "planned" ? "Planned finish" : "Projected finish";
  const severity = projection.currentDriftMinutes !== null ? driftSeverity(projection.currentDriftMinutes) : "on-schedule";
  return (
    <p
      title={projection.finish.kind === "projected" ? "An estimate. It assumes the live cue runs to its planned end and the cues still to come run to their planned length. Hold moves it later." : "The plan's own finish, before any cue has gone live."}
      className={cn(
        "text-console-meta mt-1 tabular-nums",
        severity === "significant" ? "text-status-orange font-medium" : "text-muted-2"
      )}
    >
      {label} ~{formatClockTime(projection.finish.at, { tz, format: timeFormat })}
      <span className="sr-only">
        {projection.finish.kind === "projected" ? ". An estimate: it assumes the live cue runs to its planned end and the cues still to come run to their planned length." : ". The plan's own finish, before any cue has gone live."}
      </span>
    </p>
  );
}

interface ActivityRow {
  detail: string | null;
  created_at: string;
}

// The center panel used to just say "Session finished." for the rest of
// the operator's shift — the single largest piece of screen real estate
// doing nothing at exactly the moment there's the most to review.
//
// 2026-09 product-integrity pass: start/finish/actual-runtime now come from
// computeSessionTimingReport (item_actuals), not activity_log string-
// matching. The old approach had a real, already-documented fragility —
// activity_log has no session_id, so pairing "Started"/"Finished session"
// required a backward walk that bailed on a "Switched session" boundary —
// and, less obviously, a correctness gap the walk itself couldn't see: the
// "Started" entry is logged only once per Start press, so it's immune to a
// mid-show backward jump overwriting item 1's actualStart, but that same
// immunity meant it couldn't reflect a session_specific reset + re-run
// either — the newest "Finished session" always wins regardless of which
// session it actually belongs to once two sessions interleave in the same
// operator's activity feed. item_actuals is scoped by program id, which is
// unambiguous per session by construction — no walk, no bail case, no
// cross-session mis-pairing possible. Alert count is the one thing here
// that's still, correctly, an activity_log-only concept (no other record
// of "an alert was raised" exists) — scoped by the report's own
// actualStart/actualFinish window instead of the old walk's Started/
// Finished boundaries, same idea, simpler and no longer string-fragile.
function SessionSummary({ session, state }: { session: Session; state: LiveState }) {
  const eventId = useEventId();
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const { timezone: reportTz, timeFormat: reportFormat } = useEventClock();
  const report = computeSessionTimingReport(session, state, reportTz);

  useEffect(() => {
    let cancelled = false;
    supabaseBrowser()
      .from("activity_log")
      .select("detail, created_at")
      .eq("event_id", eventId)
      .order("created_at", { ascending: false })
      .limit(50)
      .then(({ data }: { data: ActivityRow[] | null }) => {
        if (!cancelled && data) setRows(data);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  const items = session.items.filter((i) => i.type === "item");
  const breaks = session.items.filter((i) => i.type === "break");
  const notesCount = session.items.filter((i) => effectiveNotes(state, i).length > 0).length;
  const itemsRun = report.items.filter((i) => i.program.type === "item" && i.exception === "none").length;

  const alertCount =
    rows && report.actualStart && report.actualFinish
      ? rows.filter(
          (r) => r.detail?.startsWith("Alert:") && r.created_at >= report.actualStart! && r.created_at <= report.actualFinish!
        ).length
      : 0;

  return (
    <div className="h-full flex flex-col justify-center">
      <SectionLabel>Session Summary</SectionLabel>
      <p className="text-console-lg text-primary mt-2">
        {session.dayLabel} · {session.sessionLabel}
      </p>
      {report.actualStart && report.actualFinish && (
        <p className="text-console-meta text-muted-2 mt-1">
          {formatClockTime(report.actualStart, { tz: reportTz, format: reportFormat })} – {formatClockTime(report.actualFinish, { tz: reportTz, format: reportFormat })}
        </p>
      )}

      <div className="grid grid-cols-2 gap-x-8 gap-y-5 mt-8 max-w-sm">
        <Stat label="Items run" value={`${itemsRun}/${items.length}`} />
        <Stat label="Breaks" value={String(breaks.length)} />
        <Stat label="Scheduled" value={formatMinutes(report.plannedDurationMinutes)} />
        <Stat
          label="Actual runtime"
          value={report.actualDurationMinutes !== null ? formatMinutes(report.actualDurationMinutes) : "—"}
        />
      </div>

      {(notesCount > 0 || alertCount > 0) && (
        <div className="mt-8 pt-6 border-t border-line flex flex-col gap-1.5 max-w-sm">
          {alertCount > 0 && (
            <p className="text-console-meta text-muted">
              {alertCount} alert{alertCount === 1 ? "" : "s"} raised during the session
            </p>
          )}
          {notesCount > 0 && (
            <p className="text-console-meta text-muted">
              {notesCount} item{notesCount === 1 ? "" : "s"} had stage notes
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-console-lg text-primary tabular-nums">{value}</p>
      <p className="text-console-meta text-muted-2 mt-1">{label}</p>
    </div>
  );
}
