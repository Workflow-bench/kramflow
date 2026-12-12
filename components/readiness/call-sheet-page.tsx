"use client";

import { FreshnessQr } from "@/components/insight/freshness-qr";
import { useEffect, useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { useEventClock, useEventId } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { useSessions } from "@/lib/use-sessions";
import { useReadiness } from "@/lib/use-readiness";
import { buildCallSheet, type CallContact, type CallFlag } from "@/lib/domain/call-sheet";

// A printable crew call sheet (KF-176): the calls already in Crew and calls, laid out for paper or Save as PDF. It sends, invites and acknowledges
// nothing: a call is issued and acknowledged only where the person answers it. Contacts come from the server route that enforces the contacts right;
// without it there is simply no contact column.
const FLAG_TEXT: Record<CallFlag, string> = { unissued: "NOT ISSUED", changed: "CHANGED SINCE ISSUE", issued: "Issued", declined: "DECLINED" };

export function CallSheetPage() {
  const eventId = useEventId();
  const clock = useEventClock();
  const sessions = useSessions();
  const connection = useConnectionStatus();
  const { load } = useReadiness(eventId);
  const [contacts, setContacts] = useState<{ eventId: string; value: Record<string, CallContact> | null } | null>(null);
  const canContacts = load.kind === "ready" && load.snap.can.contacts;
  useEffect(() => {
    if (!canContacts) return;
    let live = true;
    fetch(`/api/events/${encodeURIComponent(eventId)}/readiness/contacts`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => live && setContacts({ eventId, value: d?.ok ? d.contacts ?? {} : null }))
      .catch(() => live && setContacts({ eventId, value: null }));
    return () => { live = false; };
  }, [eventId, canContacts]);
  const contactsPending = canContacts && contacts?.eventId !== eventId;
  const contactsFailed = canContacts && contacts?.eventId === eventId && contacts.value === null;
  const contactMap = canContacts && contacts?.eventId === eventId ? contacts.value : null;
  const generatedAt = load.kind === "ready" ? load.snap.serverNow : null;
  const sheet = useMemo(
    () => (load.kind === "ready" ? buildCallSheet({ requirements: load.snap.requirements, assignments: load.snap.assignments, people: load.snap.people.filter((p) => !p.removedAt), sessions, tz: clock.timezone ?? null, generatedAt: load.snap.serverNow, contacts: contactMap }) : null),
    [load, sessions, clock.timezone, contactMap]
  );
  const eventName = sessions[0]?.eventName ?? "Event";
  const stamp = generatedAt ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", ...(clock.timezone ? { timeZone: clock.timezone } : {}) }).format(Date.parse(generatedAt)) : null;

  let body: React.ReactNode;
  if (load.kind === "loading" || (load.kind === "ready" && contactsPending)) body = <LoadingState title="Loading calls…" />;
  else if (load.kind === "disabled") body = <EmptyState title="Crew calls aren't installed on this database yet" body="There are no recorded calls to print. Nothing here is a confirmed call." />;
  else if (load.kind === "refused") body = <ErrorState title="No access" body={load.message} />;
  else if (load.kind === "error") body = <ErrorState title={load.message} body="No call sheet can be made from data that could not be read." />;
  else if (sheet) {
    body = sheet.groups.length === 0 ? (
      <EmptyState title="No calls to print yet" body="Add crew roles and assign people in Crew and calls. Calls with a time and place appear here." />
    ) : (
      <table className="w-full border-collapse text-console-sm print:text-[10.5pt]" data-call-sheet>
        <thead>
          {/* A table header repeats at the top of every printed page, so identity and time zone are on each sheet. */}
          <tr>
            <th colSpan={7} className="text-left align-top pb-3 font-normal">
              <p className="text-console-lg text-primary print:text-black" data-sheet-title>{eventName}: crew call sheet</p>
              <p className="text-console-meta text-muted-2 print:text-black" data-sheet-meta>
                Generated {stamp}{clock.timezone ? ` (${clock.timezone})` : " (event time zone not set: times shown in this device's zone)"} · Latest issued call version: {sheet.latestIssuedCall ?? "none issued"}
              </p>
              <p className="text-console-meta text-muted-2 print:text-black" data-sheet-notice>Printing this sheet does not invite, send, accept or acknowledge anything. A call counts as issued or acknowledged only where the person has been issued it and has answered in the app.</p>
              <p className="text-console-meta text-muted-2 print:text-black" data-sheet-totals>{sheet.totals.calls} call{sheet.totals.calls === 1 ? "" : "s"}: {sheet.totals.notIssued} not issued · {sheet.totals.changedSinceIssue} changed since issue · {sheet.totals.awaitingResponse} awaiting a response · {sheet.totals.declined} declined</p>
              {!sheet.contactsIncluded && <p className="text-console-meta text-muted-2 print:text-black" data-sheet-no-contacts>{contactsFailed ? "Contact details could not be read, so none are on this sheet." : "Phone numbers and email addresses are not on this sheet: they are shown only to people who may read contacts."}</p>}
            </th>
          </tr>
          <tr className="text-left text-console-label uppercase tracking-wide text-muted-2 print:text-black border-b border-line print:border-black">
            <th className="py-1 pr-2">Role</th><th className="py-1 pr-2">Person</th><th className="py-1 pr-2">Call</th><th className="py-1 pr-2">Release</th><th className="py-1 pr-2">Location</th><th className="py-1 pr-2">Status</th><th className="py-1">{sheet.contactsIncluded ? "Contact" : "Response needed"}</th>
          </tr>
        </thead>
        {sheet.groups.map((g) => (
          <tbody key={g.key} data-group={g.key}>
            <tr><th colSpan={7} className="text-left pt-4 pb-1 text-console-md text-primary print:text-black">{g.label}</th></tr>
            {g.rows.map((r) => (
              <tr key={r.assignmentId} data-flag={r.flag} className="align-top border-b border-line-soft print:border-neutral-400 break-inside-avoid">
                <td className="py-1.5 pr-2 break-words max-w-[10rem]">{r.role}{r.department ? <span className="block text-console-meta text-muted-2 print:text-black">{r.department}</span> : null}</td>
                <td className="py-1.5 pr-2 break-words max-w-[10rem]">{r.person}</td>
                <td className="py-1.5 pr-2 tabular-nums">{r.callTime ? <>{r.callDate}<span className="block">{r.callTime}</span></> : "Not set"}<span className="block text-console-meta text-muted-2 print:text-black">call v{r.callVersion}</span></td>
                <td className="py-1.5 pr-2 tabular-nums">{r.releaseTime ?? "Not set"}</td>
                <td className="py-1.5 pr-2 break-words max-w-[9rem]">{r.location ?? "Not set"}</td>
                <td className="py-1.5 pr-2"><strong>{FLAG_TEXT[r.flag]}</strong>{r.issuedVersion !== null ? <span className="block text-console-meta">issued v{r.issuedVersion}</span> : null}<span className="block text-console-meta text-muted-2 print:text-black">{r.stateLabel}</span></td>
                <td className="py-1.5 break-words max-w-[11rem]">{sheet.contactsIncluded ? (r.contact ?? "No contact on file") : (r.outstanding ?? "None")}</td>
              </tr>
            ))}
            {g.unfilled.map((u) => (<tr key={u.role} data-unfilled><td colSpan={7} className="py-1.5 text-console-meta"><strong>Unfilled:</strong> {u.role}, {u.missing} still needed</td></tr>))}
          </tbody>
        ))}
      </table>
    );
  }

  return (
    <main className="min-h-screen bg-background flex flex-col print:bg-white print:text-black">
      <div className="print:hidden"><EventShellHeader title="Call sheet" connectionStatus={connection} /></div>
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-5 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 flex-wrap print:hidden">
          <p className="text-console-meta text-muted-2 max-w-[62ch]">The calls recorded in Crew and calls, as a page to print or save as PDF. Nothing is sent from here.</p>
          <div className="flex items-center gap-2">
            <Button variant="primary" onClick={() => window.print()} disabled={!sheet || sheet.groups.length === 0}><Printer className="h-4 w-4" strokeWidth={2} /> Print or save as PDF</Button>
            <LinkButton href={`/e/${eventId}/readiness`} variant="ghost">Back to Readiness</LinkButton>
          </div>
        </div>
        <FreshnessQr eventId={eventId} pack="call-sheet" />
        {body}
      </div>
    </main>
  );
}
