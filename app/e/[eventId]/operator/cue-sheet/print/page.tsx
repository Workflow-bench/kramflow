"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, Printer } from "lucide-react";
import { useSessions } from "@/lib/use-sessions";
import { useEventId } from "@/lib/event-context";
import { Button, LinkButton } from "@/components/ui/button";
import { FreshnessQr } from "@/components/insight/freshness-qr";

// Report finding #28 — a printable/PDF export path for the cue sheet. This
// is a standalone light-on-white page rather than reusing the operator
// console's dark theme: a stage manager's printed rundown needs to be
// legible on paper and cheap to print, not visually consistent with the
// on-screen console. "Export PDF" opens this route, and window.print()
// hands off to the browser's own Save-as-PDF — no PDF-generation
// dependency needed, and it inherits the browser's real pagination instead
// of a hand-rolled one.
export default function CueSheetPrintPage() {
  const eventId = useEventId();
  const sessions = useSessions();
  const [eventName, setEventName] = useState("");
  // Review 14: a printout has to say which version it is. Captured once on
  // mount so the header and the paper agree.
  const [generatedAt] = useState(() => {
    const d = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return `${d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} (${tz})`;
  });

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

      <div className="max-w-4xl mx-auto px-6 py-8 print:p-0 print:max-w-none">
        <h1 className="text-2xl font-semibold">{eventName || "Cue Sheet"}</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Cue sheet · printed {generatedAt}. Times are the planned schedule, not what actually ran.
        </p>

        <FreshnessQr eventId={eventId} pack="cue-sheet" />

        {sessions.length === 0 && <p className="mt-4 text-neutral-500">No sessions to print yet.</p>}

        {sessions.map((session, sessionIndex) => {
          const partitionLabel = new Map(session.partitions.map((p) => [p.id, p.label]));
          let lastPartitionKey: string | null | undefined = undefined;
          return (
            <section key={session.id} className={sessionIndex > 0 ? "mt-10 print:break-before-page print:mt-0" : "mt-6"}>
              <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">
                {session.dayLabel} • {session.sessionLabel}
              </h2>
              <table className="w-full mt-3 text-sm border-collapse table-fixed">
                {/* table-header-group repeats this header on every printed
                    page, including the session name, so page 3 still says
                    which session it belongs to. */}
                <thead className="[display:table-header-group]">
                  <tr className="hidden print:table-row">
                    <th colSpan={5} className="pb-1 text-left text-xs font-medium text-neutral-500">
                      {eventName ? `${eventName} · ` : ""}
                      {session.dayLabel} • {session.sessionLabel}
                    </th>
                  </tr>
                  <tr className="text-left text-neutral-500 border-b border-neutral-300">
                    <th className="py-1.5 pr-2 font-normal w-10">#</th>
                    <th className="py-1.5 pr-2 font-normal w-24">Start</th>
                    <th className="py-1.5 pr-2 font-normal">Item</th>
                    <th className="py-1.5 pr-2 font-normal">Presenter</th>
                    <th className="py-1.5 pr-2 font-normal w-20 text-right">Duration</th>
                  </tr>
                </thead>
                {/* Each cue is its own tbody so it can be kept whole on one page, and a section's label shares a tbody with its first cue so the
                    label can never be left alone at the bottom of a page (KF-091). */}
                {session.items.length === 0 && (
                  <tbody>
                    <tr>
                      <td colSpan={5} className="py-3 text-neutral-400">
                        No cues in this session.
                      </td>
                    </tr>
                  </tbody>
                )}
                {session.items.map((item) => {
                  const key = item.partitionId ?? item.sectionLabel ?? null;
                  const showSectionHeader = key !== lastPartitionKey;
                  lastPartitionKey = key;
                  const label = item.partitionId ? partitionLabel.get(item.partitionId) : item.sectionLabel;
                  return (
                    <tbody key={item.id} className="print:break-inside-avoid">
                      {showSectionHeader && label && (
                        <tr>
                          <td colSpan={5} className="pt-3 pb-1 text-xs font-medium uppercase tracking-wide text-neutral-500 [overflow-wrap:anywhere]">
                            {label}
                          </td>
                        </tr>
                      )}
                      <tr className="border-b border-neutral-100">
                        <td className="py-1.5 pr-2 tabular-nums text-neutral-500 align-top">{item.order}</td>
                        <td className="py-1.5 pr-2 tabular-nums text-neutral-500 align-top">{item.scheduledStart ?? "—"}</td>
                        <td className="py-1.5 pr-2 align-top [overflow-wrap:anywhere]">
                          {item.title}
                          {item.type === "break" && <span className="text-neutral-400"> (break)</span>}
                        </td>
                        <td className="py-1.5 pr-2 text-neutral-600 align-top [overflow-wrap:anywhere]">{item.presenter ?? ""}</td>
                        <td className="py-1.5 pr-2 tabular-nums text-neutral-500 text-right align-top">
                          {item.durationMinutes > 0 ? `${item.durationMinutes}m` : ""}
                        </td>
                      </tr>
                    </tbody>
                  );
                })}
              </table>
            </section>
          );
        })}
      </div>
    </main>
  );
}
