"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, Printer } from "lucide-react";
import { useSessions } from "@/lib/use-sessions";
import { useEventStore } from "@/lib/store";
import { useEventId } from "@/lib/event-context";
import { useEventClock } from "@/lib/event-context";
import { BASELINE_LABEL, VARIANCE_LEGEND, describeVariance } from "@/lib/time-language";
import { computeSessionTimingReport, formatClockTime, formatMinutes, type ItemVariance } from "@/lib/timing";
import type { LiveState, Session } from "@/lib/types";
import { Button, LinkButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { closeoutOf, type Closeout } from "@/lib/plan/closeout";
import { AiReportSummary } from "@/components/operator/ai-report-summary";

const EXCEPTION_LABEL: Record<ItemVariance["exception"], string> = {
  none: "",
  "in-progress": "In progress",
  "not-reached": "Not started",
  skipped: "Skipped",
  interrupted: "interrupted",
};

// C. PROFESSIONAL WORKFLOW GAP — "what actually happened, vs. what was
// planned" had no answer anywhere once a session ended beyond Console's own
// SessionSummary (components/operator/live-details-panel.tsx), a brief
// glance-and-move-on card that derives its one "actual runtime" number from
// activity_log's Started/Finished string-matching (a real, pre-existing,
// documented limitation of that component — activity_log has no
// session_id). This is the fuller item-by-item version, reusing the SAME
// canonical timing engine (lib/timing.ts's computeSessionTimingReport) the
// live Operator Console projection uses — deliberately built on item_actuals
// instead, which IS keyed correctly per session (via each program's own
// id), not a second, independently-arrived-at set of numbers.
//
// Same print-to-PDF pattern the Cue Sheet already established (see
// .../cue-sheet/print/page.tsx's own comment) — a standalone light page,
// window.print() hands off to the browser's real Save-as-PDF, no second
// PDF-generation stack. No CSV/export variant: nothing here is meaningfully
// reusable as raw data outside this page (it's a summary derived on the
// fly from item_actuals, not a source-of-truth data export).
export default function TimingReportPage() {
  const eventId = useEventId();
  const sessions = useSessions();
  const { state } = useEventStore();
  const [eventName, setEventName] = useState("");
  const [generatedAt] = useState(() => {
    const d = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return `${d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} (${tz})`;
  });

  const [closeout, setCloseout] = useState<Closeout | "off" | "error" | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all(["incident", "exception", "rehearsal_note"].map((k) => fetch(`/api/events/${eventId}/records?kind=${k}`, { cache: "no-store" }).then((r) => r.json())))
      .then((all) => { if (!alive) return; if (all.some((d) => !d.ok)) return setCloseout("error"); if (all.every((d) => d.enabled === false)) return setCloseout("off"); setCloseout(closeoutOf(all.flatMap((d) => d.records ?? []))); })
      .catch(() => alive && setCloseout("error"));
    return () => { alive = false; };
  }, [eventId]);

  useEffect(() => {
    fetch(`/api/events/${eventId}`)
      .then((res) => res.json())
      .then((data) => setEventName(data?.event?.name ?? ""))
      .catch(() => {});
  }, [eventId]);

  return (
    <main className="min-h-screen bg-white text-black">
      <div className="print:hidden sticky top-0 flex items-center justify-between gap-3 border-b border-neutral-200 bg-white px-6 h-14">
        <LinkButton href={`/e/${eventId}/operator/cue-sheet`} variant="ghost" size="sm">
          <ChevronLeft className="h-4 w-4" strokeWidth={2} />
          Back
        </LinkButton>
        <Button variant="primary" size="sm" onClick={() => window.print()}>
          <Printer className="h-4 w-4" strokeWidth={2} />
          Print / Save as PDF
        </Button>
      </div>

      <div className="max-w-3xl mx-auto px-6 py-8 print:p-0 print:max-w-none">
        <h1 className="text-2xl font-semibold">{eventName || "Timing Report"}</h1>
        <p className="text-neutral-500 text-sm mt-1">
          Show report · planned vs. actual, most recent run of each session · generated {generatedAt}.
        </p>
        {/* Review 14: the sign convention is stated once, up front, so a
            printed "+5m" can't be read either way. */}
        <p className="text-neutral-500 text-sm mt-1">
          Variance = actual − planned. <span className="text-orange-700">+ over</span> means it ran long;{" "}
          <span className="text-blue-700">− under</span> means it ran short.
        </p>

        {sessions.length === 0 && <p className="mt-4 text-neutral-500">No sessions to report on yet.</p>}

        {sessions.length > 0 && <AiReportSummary eventId={eventId} eventName={eventName} sessions={sessions} state={state} />}

        {sessions.map((session, sessionIndex) => (
          <SessionReportSection
            key={session.id}
            session={session}
            state={state}
            isFirst={sessionIndex === 0}
          />
        ))}

        <section className="mt-10 print:break-before-page" aria-label="Closeout" data-closeout>
          <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">Closeout</h2>
          {closeout === null && <p role="status" className="mt-3 text-sm text-neutral-500">Loading…</p>}
          {closeout === "error" && <p className="mt-3 text-sm text-red-700" role="alert">Couldn&apos;t read the incidents and exceptions. That is not &ldquo;none&rdquo;.</p>}
          {closeout === "off" && <p className="mt-3 text-sm text-neutral-500">Incidents and exceptions aren&apos;t enabled on this database, so none were kept.</p>}
          {closeout && closeout !== "off" && closeout !== "error" && (closeout.empty ? <p className="mt-3 text-sm text-neutral-500">Nothing was recorded. That does not mean nothing happened.</p> : (
            <div className="mt-3 text-sm">
              {closeout.incidents.length > 0 && <><h3 className="font-medium">Incidents</h3><ul className="list-disc pl-5">{closeout.incidents.map((i) => <li key={i.id}>{i.severity.toUpperCase()} — {i.summary}</li>)}</ul></>}
              {closeout.openExceptions.length > 0 && <><h3 className="mt-3 font-medium text-orange-700">Still open</h3><ul className="list-disc pl-5">{closeout.openExceptions.map((e) => <li key={e.id}>{e.summary} ({e.state})</li>)}</ul></>}
              {closeout.closedExceptions.length > 0 && <><h3 className="mt-3 font-medium">Closed</h3><ul className="list-disc pl-5">{closeout.closedExceptions.map((e) => <li key={e.id}>{e.summary}</li>)}</ul></>}
              {closeout.openRehearsalNotes.length > 0 && <><h3 className="mt-3 font-medium">Rehearsal notes not resolved</h3><ul className="list-disc pl-5">{closeout.openRehearsalNotes.map((n) => <li key={n.id}>{n.note}</li>)}</ul></>}
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}

function SessionReportSection({ session, state, isFirst }: { session: Session; state: LiveState; isFirst: boolean }) {
  const { timezone: tz, timeFormat } = useEventClock();
  const clock = (iso: string) => formatClockTime(iso, { tz, format: timeFormat });
  const report = computeSessionTimingReport(session, state, tz);
  const hasRun = report.actualStart !== null;
  const isFinished = report.isFinished;
  // A resetSession leaves item_actuals in place (real timing history) but
  // removes the session's progress_by_session entry entirely — so hasRun
  // stays true (there IS a prior run to report on) while currentOrder is
  // null, which is neither "in progress" (that needs a real currentOrder)
  // nor "finished." Distinguishing this from a genuinely-running session
  // matters: "still in progress" would be an honest-sounding but wrong
  // claim about a session that was deliberately stopped, not one that's
  // actively advancing right now. Live-verified this exact state during
  // the 2026-09 product-integrity pass's resetSession testing.
  const currentOrder = state.progressBySession[session.id]?.currentOrder ?? null;
  const wasReset = hasRun && !isFinished && currentOrder === null;

  return (
    <section className={isFirst ? "mt-6" : "mt-10 print:break-before-page print:mt-0"}>
      <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">
        {session.dayLabel} • {session.sessionLabel}
      </h2>

      {!hasRun ? (
        <p className="mt-3 text-neutral-500 text-sm">This session has not been run yet. Nothing to report.</p>
      ) : (
        <>
          {wasReset && (
            <p className="mt-3 text-sm text-neutral-500 bg-neutral-50 border border-neutral-200 rounded px-3 py-2">
              This session&apos;s progress was reset and it isn&apos;t currently active. Figures below are from its
              most recent run, preserved as timing history.
            </p>
          )}
          {!isFinished && !wasReset && (
            <p className="mt-3 text-sm text-neutral-500 bg-neutral-50 border border-neutral-200 rounded px-3 py-2">
              This session is still in progress. Figures below reflect what&apos;s happened so far, not a final
              summary. Items not yet reached aren&apos;t listed as exceptions.
            </p>
          )}

          {/* SESSION SUMMARY */}
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3">
            <Stat label="Planned" value={formatMinutes(report.plannedDurationMinutes)} />
            <Stat
              label="Actual"
              value={
                isFinished && report.actualDurationMinutes !== null
                  ? formatMinutes(report.actualDurationMinutes)
                  : wasReset
                    ? "—"
                    : "In progress"
              }
            />
            <Stat
              label="Ran"
              value={
                report.actualStart && isFinished && report.actualFinish
                  ? `${clock(report.actualStart)} – ${clock(report.actualFinish)}`
                  : report.actualStart
                    ? `${clock(report.actualStart)} – ${wasReset ? "not completed" : "in progress"}`
                    : "—"
              }
            />
            <Stat
              label="Cues completed"
              value={`${report.items.filter((i) => i.exception === "none").length}/${report.items.length}`}
            />
          </div>

          {/* What the numbers are measured against, and what the sign means (KF-096/097). */}
          <p className="mt-4 text-xs text-neutral-500">
            Planned = {BASELINE_LABEL.planned}. Actual = {BASELINE_LABEL.actual}. {VARIANCE_LEGEND}
          </p>

          {/* TIMING OUTCOME */}
          <div className="mt-5 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <VarianceStat label="Start variance" minutes={report.startVarianceMinutes} />
            {isFinished && <VarianceStat label="Finish variance" minutes={report.finishVarianceMinutes} />}
            <BiggestVariance label="Biggest overrun" items={report.items} direction="over" />
            <BiggestVariance label="Biggest underrun" items={report.items} direction="under" />
          </div>

          {/* ITEM-BY-ITEM VARIANCE */}
          <table className="w-full mt-5 text-sm border-collapse">
            <thead className="[display:table-header-group]">
              <tr className="text-left text-neutral-500 border-b border-neutral-300">
                <th className="py-1.5 pr-2 font-normal w-8">#</th>
                <th className="py-1.5 pr-2 font-normal">Cue</th>
                <th className="py-1.5 pr-2 font-normal w-16 text-right">Planned</th>
                <th className="py-1.5 pr-2 font-normal w-16 text-right">Actual</th>
                <th className="py-1.5 pr-2 font-normal w-24 text-right">Variance</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((item) => (
                <tr key={item.program.id} className="border-b border-neutral-100 print:break-inside-avoid">
                  <td className="py-1.5 pr-2 tabular-nums text-neutral-500">{item.program.order}</td>
                  <td className="py-1.5 pr-2">
                    {item.program.title}
                    {item.program.type === "break" && <span className="text-neutral-400"> (break)</span>}
                  </td>
                  <td className="py-1.5 pr-2 tabular-nums text-neutral-500 text-right">
                    {item.plannedMinutes > 0 ? `${item.plannedMinutes}m` : "—"}
                  </td>
                  <td className="py-1.5 pr-2 tabular-nums text-neutral-500 text-right">
                    {item.actualMinutes !== null ? `${item.actualMinutes}m` : <span className="text-neutral-400">—</span>}
                  </td>
                  <td className="py-1.5 pr-2 tabular-nums text-right">
                    {item.varianceMinutes !== null ? (
                      <span className={cn(item.varianceMinutes > 0 ? "text-orange-700" : item.varianceMinutes < 0 ? "text-blue-700" : "text-neutral-400")}>
                        {describeVariance(item.varianceMinutes, "duration")}
                      </span>
                    ) : (
                      <span className="text-neutral-400">{EXCEPTION_LABEL[item.exception]}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* NOTABLE EXCEPTIONS — only genuinely notable states: a real
              skip or a real interruption. "in-progress" (the live item)
              and "not-reached" (hasn't happened yet) are the expected,
              unremarkable state of a session that's still running, so
              they're excluded here even though the table above still
              shows them accurately. */}
          {report.items.some((i) => i.exception === "skipped" || i.exception === "interrupted") && (
            <div className="mt-4 text-sm text-neutral-600">
              <p className="font-medium text-neutral-700">Notable exceptions</p>
              <ul className="mt-1.5 list-disc list-inside">
                {report.items
                  .filter((i) => i.exception === "skipped" || i.exception === "interrupted")
                  .map((i) => (
                    <li key={i.program.id}>
                      {i.program.title}: {i.exception === "skipped" ? "never run" : "started but not completed (interrupted)"}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-lg tabular-nums">{value}</p>
      <p className="text-xs text-neutral-500 mt-0.5">{label}</p>
    </div>
  );
}

function VarianceStat({ label, minutes }: { label: string; minutes: number | null }) {
  if (minutes === null) {
    return (
      <p>
        <span className="text-neutral-500">{label}:</span> <span className="text-neutral-400">—</span>
      </p>
    );
  }
  return (
    <p>
      <span className="text-neutral-500">{label}:</span>{" "}
      <span className={minutes > 0 ? "text-orange-700" : minutes < 0 ? "text-blue-700" : "text-neutral-700"}>
        {describeVariance(minutes, "clock")}
      </span>
    </p>
  );
}

function BiggestVariance({ label, items, direction }: { label: string; items: ItemVariance[]; direction: "over" | "under" }) {
  const candidates = items.filter((i) => i.varianceMinutes !== null && (direction === "over" ? i.varianceMinutes > 0 : i.varianceMinutes < 0));
  if (candidates.length === 0) {
    return (
      <p>
        <span className="text-neutral-500">{label}:</span> <span className="text-neutral-400">none</span>
      </p>
    );
  }
  const worst = candidates.reduce((a, b) => (Math.abs(a.varianceMinutes!) > Math.abs(b.varianceMinutes!) ? a : b));
  return (
    <p>
      <span className="text-neutral-500">{label}:</span>{" "}
      <span className={direction === "over" ? "text-orange-700" : "text-blue-700"}>
        {worst.program.title} ({describeVariance(worst.varianceMinutes!, "duration")})
      </span>
    </p>
  );
}
