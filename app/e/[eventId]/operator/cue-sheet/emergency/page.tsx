"use client";

import { FreshnessQr } from "@/components/insight/freshness-qr";
import { Fragment, useEffect, useState } from "react";
import { ChevronLeft, Printer } from "lucide-react";
import { Button, LinkButton } from "@/components/ui/button";
import { useEventId } from "@/lib/event-context";
import type { ExportProvenance } from "@/lib/export/cue-export";

// Inventory KF-085: an emergency pack, printed or saved as PDF. One
// role-scoped read of the plan (the same JSON export, so it is audited like
// any other export and a viewer never receives presenter contacts) rendered as
// a light, paper-friendly document: version and timezone at the top, key
// contacts, fallback instructions, then the rundown. It states plainly what it
// is: the PLANNED times as of when it was generated, not live state.

interface Cue {
  id: string;
  order: number;
  section: string | null;
  type: string;
  name: string;
  start: string | null;
  end: string | null;
  durationMinutes: number;
  presenter?: string | null;
  presenterContact?: string | null;
  status?: string;
  notes?: string | null;
}
interface PackSession {
  id: string;
  dayLabel: string;
  sessionLabel: string;
  cues: Cue[];
}
interface Pack {
  provenance: ExportProvenance;
  sessions: PackSession[];
}

interface Essential { key: string; body: string; updatedAt: string; updatedByName: string | null }
interface IssueRow { id: string; versionNumber: number; label: string | null }
type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; pack: Pack };

export default function EmergencyPackPage() {
  const eventId = useEventId();
  const [state, setState] = useState<State>({ kind: "loading" });
  // Which plan the pack is made from: "current" (the plan now) or an issued version, exactly as issued.
  const [source, setSource] = useState("current");
  const [issues, setIssues] = useState<IssueRow[]>([]);
  // The event's own written fallback instructions and support owner (Readiness > Essentials). null = could not be read; [] = none written.
  const [essentials, setEssentials] = useState<Essential[] | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/events/${encodeURIComponent(eventId)}/issues`, { cache: "no-store" }).then((r) => r.json()).then((d) => live && Array.isArray(d?.issues) && setIssues(d.issues)).catch(() => {});
    fetch(`/api/events/${encodeURIComponent(eventId)}/readiness`, { cache: "no-store" }).then((r) => r.json()).then((d) => live && setEssentials(d?.enabled === false ? [] : Array.isArray(d?.essentials) ? d.essentials : null)).catch(() => live && setEssentials(null));
    return () => { live = false; };
  }, [eventId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/cue-sheet/export?eventId=${encodeURIComponent(eventId)}&format=json&pack=full${source !== "current" ? `&issue=${encodeURIComponent(source)}` : ""}`, { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !body?.provenance) setState({ kind: "error", message: body?.error ?? "Couldn't generate the emergency pack." });
        else setState({ kind: "ready", pack: body as Pack });
      } catch {
        if (!cancelled) setState({ kind: "error", message: "Couldn't reach the server, so no pack was generated. Nothing was printed or changed." });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId, source]);

  return (
    <main className="min-h-screen bg-white text-black">
      {/* F06 (whole-app audit): the toolbar wraps on narrow screens and enlarged text instead of crushing the print action
          into one word per line and clipping it at the edge. Paper pages keep their light, native controls (print preview
          shares this markup), sized for touch. Print content and behaviour are unchanged. */}
      <div className="print:hidden sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-neutral-200 bg-white px-4 sm:px-6 py-2 min-h-14">
        <LinkButton href={`/e/${eventId}/operator/cue-sheet`} variant="ghost" size="sm">
          <ChevronLeft className="h-4 w-4" strokeWidth={2} />
          Back
        </LinkButton>
        <label className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
          Made from
          <select value={source} onChange={(e) => { setState({ kind: "loading" }); setSource(e.target.value); }} className="min-h-9 max-w-full min-w-0 rounded border border-neutral-300 bg-white px-2 py-1 text-sm text-black [@media(pointer:coarse)]:min-h-11" aria-label="Made from">
            <option value="current">The plan as it is now</option>
            {issues.map((i) => (<option key={i.id} value={i.id}>Issued version {i.versionNumber}{i.label ? `: ${i.label}` : ""}</option>))}
          </select>
        </label>
        <Button variant="primary" size="sm" className="h-auto min-h-8 max-w-full py-1.5 text-left" onClick={() => window.print()} disabled={state.kind !== "ready"}>
          <Printer className="h-4 w-4" strokeWidth={2} />
          Print / Save as PDF
        </Button>
      </div>

      <div className="max-w-4xl mx-auto px-6 py-8 print:p-0 print:max-w-none">
        {state.kind === "loading" && <p className="text-neutral-500" aria-busy="true">Generating the emergency pack…</p>}
        {state.kind === "error" && <p className="text-neutral-700">{state.message}</p>}
        {state.kind === "ready" && <PackBody pack={state.pack} essentials={essentials} />}
      </div>
    </main>
  );
}

function PackBody({ pack, essentials }: { pack: Pack; essentials: Essential[] | null }) {
  const eventId = useEventId();
  const written = (key: string) => essentials?.find((e) => e.key === key && e.body.trim() !== "") ?? null;
  const fallback = written("emergency");
  const support = written("support_owner");
  const p = pack.provenance;
  const tz = p.event.timezone || null;
  const generated = new Date(p.generatedAt);
  const contactsOmitted = p.scope.fieldsOmitted.some((f) => f.field === "presenterContact");
  const contacts = pack.sessions.flatMap((s) =>
    s.cues.filter((c) => c.presenterContact).map((c) => ({ session: `${s.dayLabel} · ${s.sessionLabel}`, cue: c }))
  );
  return (
    <>
      <h1 className="text-2xl font-semibold">{p.event.name} · Emergency pack</h1>
      <FreshnessQr eventId={eventId} pack="emergency" issue={p.plan.issuedVersion} />
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-neutral-500">Plan</dt>
        <dd className="font-medium">{p.plan.label}</dd>
        <dt className="text-neutral-500">Generated</dt>
        <dd>
          {generated.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} (this device&apos;s time zone) · {p.generatedAt} UTC · by {p.generatedBy.name}
        </dd>
        <dt className="text-neutral-500">Event time zone</dt>
        <dd>{tz ?? "Not set in the event details. Times below have no time zone attached."}</dd>
        {p.event.venue && (
          <>
            <dt className="text-neutral-500">Venue</dt>
            <dd>{p.event.venue}</dd>
          </>
        )}
        <dt className="text-neutral-500">Fingerprint</dt>
        <dd className="font-mono">{p.contentFingerprint.slice(0, 12)}</dd>
      </dl>
      <p className="mt-3 text-sm text-neutral-600">
        These are the <strong>planned</strong> times as of when this pack was generated. They are not what is happening now. If the plan has changed since, a
        newer pack is needed.
      </p>

      <section className="mt-6 break-inside-avoid">
        <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">If the app or the network is unavailable</h2>
        {fallback && (
          <div className="mt-2 text-sm" data-event-fallback>
            <p className="whitespace-pre-wrap">{fallback.body}</p>
            <p className="text-xs text-neutral-500">Written for this event{fallback.updatedByName ? ` by ${fallback.updatedByName}` : ""}, {fallback.updatedAt.slice(0, 10)}. Check it is still right.</p>
          </div>
        )}
        {!fallback && <p className="mt-2 text-sm text-neutral-600" data-event-fallback-missing>{essentials === null ? "The event's own fallback instructions could not be read for this pack." : "No fallback instructions have been written for this event yet (Readiness, Essentials). The general steps below apply."}</p>}
        <p className="mt-2 text-xs uppercase tracking-wide text-neutral-500">General steps</p>
        <ol className="mt-2 list-decimal pl-5 text-sm flex flex-col gap-1">
          <li>Keep going from this printed rundown. Each cue&apos;s planned start and length are below.</li>
          <li>Call cues and confirm readiness with your normal production communications, not through the app.</li>
          <li>Write down the actual start of each cue as it happens so the record can be corrected afterwards.</li>
          <li>When service returns, check the on-screen position against your written notes before relying on it.</li>
        </ol>
      </section>

      <section className="mt-6 break-inside-avoid" data-support-owner>
        <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">Who decides, and who to call for help</h2>
        {support ? (
          <>
            <p className="mt-2 text-sm whitespace-pre-wrap">{support.body}</p>
            <p className="text-xs text-neutral-500">Written{support.updatedByName ? ` by ${support.updatedByName}` : ""}, {support.updatedAt.slice(0, 10)}.</p>
          </>
        ) : (
          <p className="mt-2 text-sm text-neutral-600">No support or fallback owner is written down for this event. Before the show, name who may decide to switch to paper, how to reach them and what coverage exists (Readiness, Essentials).</p>
        )}
      </section>

      <section className="mt-6 break-inside-avoid">
        <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">Key contacts</h2>
        {contactsOmitted && (
          <p className="mt-2 text-sm text-neutral-600">Presenter contact details are not included in this pack because your access to this event doesn&apos;t cover them.</p>
        )}
        {!contactsOmitted && contacts.length === 0 && <p className="mt-2 text-sm text-neutral-600">No presenter contact details are recorded in the plan.</p>}
        {contacts.length > 0 && (
          <table className="w-full mt-2 text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500">
                <th className="py-1 pr-3 font-normal">Presenter</th>
                <th className="py-1 pr-3 font-normal">Cue</th>
                <th className="py-1 pr-3 font-normal">Start</th>
                <th className="py-1 font-normal">Contact</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map(({ cue, session }) => (
                <tr key={cue.id} className="border-t border-neutral-200 align-top break-inside-avoid">
                  <td className="py-1 pr-3">{cue.presenter ?? "—"}</td>
                  <td className="py-1 pr-3">
                    {cue.name}
                    <span className="block text-xs text-neutral-500">{session}</span>
                  </td>
                  <td className="py-1 pr-3 whitespace-nowrap">{cue.start ?? "—"}</td>
                  <td className="py-1 break-words">{cue.presenterContact}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {pack.sessions.map((s) => {
        let lastSection: string | null | undefined = undefined;
        return (
          <section key={s.id} className="mt-8 print:break-before-page">
            <h2 className="text-lg font-medium border-b border-neutral-300 pb-1.5">
              {s.dayLabel} · {s.sessionLabel}
            </h2>
            <table className="w-full mt-2 text-sm border-collapse">
              <thead className="[display:table-header-group]">
                <tr className="text-left text-neutral-500">
                  <th className="py-1 pr-2 font-normal w-10">#</th>
                  <th className="py-1 pr-2 font-normal w-24">Start</th>
                  <th className="py-1 pr-2 font-normal w-16">Dur</th>
                  <th className="py-1 font-normal">Item</th>
                </tr>
              </thead>
              <tbody>
                {s.cues.map((c) => {
                  const header = c.section !== lastSection && c.section ? c.section : null;
                  lastSection = c.section;
                  return (
                    <Fragment key={c.id}>
                      {header && (
                        <tr className="break-after-avoid">
                          <td colSpan={4} className="pt-3 pb-1 text-xs uppercase tracking-wide text-neutral-500">
                            {header}
                          </td>
                        </tr>
                      )}
                      <tr className="border-t border-neutral-200 align-top break-inside-avoid">
                        <td className="py-1 pr-2 tabular-nums">{c.order}</td>
                        <td className="py-1 pr-2 whitespace-nowrap tabular-nums">{c.start ?? "—"}</td>
                        <td className="py-1 pr-2 tabular-nums">{c.durationMinutes > 0 ? `${c.durationMinutes}m` : "—"}</td>
                        <td className="py-1 break-words">
                          {c.name}
                          {c.type === "break" && <span className="text-neutral-500"> (break)</span>}
                          {c.status && c.status !== "confirmed" && <span className="text-neutral-500"> · {c.status}</span>}
                          {c.presenter && <span className="block text-xs text-neutral-500">{c.presenter}</span>}
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </>
  );
}
