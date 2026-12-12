"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSessionIdentity } from "@/lib/readiness-cache";
import { READ_DEADLINE_MS } from "@/lib/use-readiness";

interface Section { title: string; lines: string[] }
interface Handover { headline: string; sections: Section[]; takesControl: false; unknown: string[] }
interface Exec { risks: { text: string; owner: string }[]; approvals: { id: string; title: string; requestedBy: string | null; waitingMinutes: number }[]; forecast: { text: string; credible: boolean }; finance: string; headline: string; riskNote: string | null; approvalsTracked: boolean }
interface Approval { issueId: string; by: string | null; note: string | null; affectedCues: number }
interface Body { ok: true; generatedAt: string; handover: Handover | null; executive: Exec | null; executiveNote: string | null; recordedApprovals: Approval[] | null; forecastBasis: string; unavailable: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const strOrNull = (v: unknown): v is string | null => v === null || isStr(v);
/**
 * The shape this screen draws from. `{ ok: true }` alone is not a brief. Anything else (a partial body, a wrong type, an HTML page) is a failed read: it is never turned into a
 * clean "none" or "0". Contract for the optional fields: `executive.riskNote` and `executive.approvalsTracked` may be absent (older server): absent riskNote = no gap is claimed;
 * absent approvalsTracked = requests waiting are NOT tracked (the cautious reading). `handover` and `executive` may be null; when `executive` is null `executiveNote` must say why.
 */
export function parseBody(d: unknown): Body | null {
  if (!isObj(d) || d.ok !== true || !isStr(d.generatedAt) || Number.isNaN(Date.parse(d.generatedAt))) return null;
  if (!isStr(d.forecastBasis) || !strList(d.unavailable) || !strOrNull(d.executiveNote ?? null)) return null;
  let handover: Handover | null = null;
  if (d.handover !== null && d.handover !== undefined) {
    const h = d.handover;
    if (!isObj(h) || !isStr(h.headline) || !strList(h.unknown) || !Array.isArray(h.sections)) return null;
    if (!h.sections.every((s) => isObj(s) && isStr(s.title) && strList(s.lines))) return null;
    handover = { headline: h.headline, sections: h.sections as Section[], takesControl: false, unknown: h.unknown };
  }
  let executive: Exec | null = null;
  if (d.executive !== null && d.executive !== undefined) {
    const e = d.executive;
    if (!isObj(e) || !isStr(e.headline) || !isStr(e.finance) || !isObj(e.forecast) || !isStr(e.forecast.text) || typeof e.forecast.credible !== "boolean") return null;
    if (!Array.isArray(e.risks) || !e.risks.every((r) => isObj(r) && isStr(r.text) && isStr(r.owner))) return null;
    if (!Array.isArray(e.approvals) || !e.approvals.every((a) => isObj(a) && isStr(a.id) && isStr(a.title) && strOrNull(a.requestedBy) && typeof a.waitingMinutes === "number")) return null;
    if (e.riskNote !== undefined && !strOrNull(e.riskNote)) return null;
    if (e.approvalsTracked !== undefined && typeof e.approvalsTracked !== "boolean") return null;
    executive = { risks: e.risks as Exec["risks"], approvals: e.approvals as Exec["approvals"], forecast: e.forecast as Exec["forecast"], finance: e.finance, headline: e.headline, riskNote: (e.riskNote ?? null) as string | null, approvalsTracked: e.approvalsTracked === true };
  } else if (!isStr(d.executiveNote)) return null;
  let recordedApprovals: Approval[] | null = null;
  if (d.recordedApprovals !== null && d.recordedApprovals !== undefined) {
    if (!Array.isArray(d.recordedApprovals) || !d.recordedApprovals.every((a) => isObj(a) && isStr(a.issueId) && strOrNull(a.by) && strOrNull(a.note) && typeof a.affectedCues === "number")) return null;
    recordedApprovals = d.recordedApprovals as Approval[];
  }
  return { ok: true, generatedAt: d.generatedAt, handover, executive, executiveNote: (d.executiveNote ?? null) as string | null, recordedApprovals, forecastBasis: d.forecastBasis, unavailable: d.unavailable };
}

/**
 * One bounded read: the deadline covers the headers AND the body. If it passes while the body is still arriving the read ends as a timeout (AbortError), never as an unreadable
 * or empty body, so a hung body is not described as a malformed reply.
 */
async function boundedRead(url: string): Promise<{ status: number; ok: boolean; json: unknown }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), READ_DEADLINE_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
    let json: unknown = null;
    try { json = await res.json(); } catch { if (ctl.signal.aborted) throw new DOMException("aborted", "AbortError"); }
    return { status: res.status, ok: res.ok, json };
  } finally {
    clearTimeout(t);
  }
}

/** What the screen holds. `key` is the event and signed-in account it was read for: held data is shown only while that is still the current choice. */
interface Held { key: string; body: Body | null; busy: boolean; /** the last attempt failed; `body` (if any) is the last good read for this same key */ failed: string | null; refused: boolean }
const empty = (key: string): Held => ({ key, body: null, busy: false, failed: null, refused: false });
const when = (iso: string) => new Date(iso).toLocaleTimeString();
const WRAP = "min-w-0 [overflow-wrap:anywhere]";

// The brief: the caller handover brief (KF-365) and the executive overview (KF-412). Read-only. Taking over the live controls is a separate action on the Run screen by the person
// taking over; nothing here changes who is in control. Sources that could not be read are named beside the statement they affect, not hidden.
// One read lifecycle: every answer is fenced by event, signed-in account and request generation; a read is bounded (headers AND body); a second read never starts while one is
// outstanding; a refused read removes what was loaded; a failed refresh keeps only the SAME event and account's last good brief, labelled stale with its own timestamp.
export function BriefView({ eventId }: { eventId: string }) {
  const userId = useSessionIdentity();
  const key = `${eventId}|${typeof userId === "string" ? userId : ""}`;
  const [held, setHeld] = useState<Held>(() => empty(key));
  const seq = useRef(0);
  const busy = useRef(false);
  if (held.key !== key) setHeld(empty(key)); // another event or account (or signed out): nothing of the previous one is shown and its in-flight read is ignored
  const h = held.key === key ? held : empty(key);
  const signedIn = typeof userId === "string";

  const read = useCallback(() => {
    if (!signedIn || busy.current) return; // one read at a time
    const mine = ++seq.current;
    busy.current = true;
    setHeld((cur) => (cur.key === key ? { ...cur, busy: true } : cur));
    const settle = (f: (cur: Held) => Held) => { if (mine === seq.current) setHeld((cur) => (cur.key === key ? f(cur) : cur)); };
    const fail = (text: string) => settle((cur) => ({ ...cur, busy: false, failed: text }));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}/insight`)
      .then((res) => {
        if (mine !== seq.current) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) { settle(() => ({ ...empty(key), refused: true })); return; }
        const b = res.ok ? parseBody(res.json) : null;
        if (!b) { fail(res.ok ? "The reply wasn't in the expected form." : "The server couldn't give the brief."); return; }
        settle(() => ({ key, body: b, busy: false, failed: null, refused: false }));
      })
      .catch((e) => fail(e instanceof Error && e.name === "AbortError" ? "No answer in time." : "Couldn't reach the server."))
      .finally(() => { if (mine === seq.current) busy.current = false; });
  }, [eventId, key, signedIn]);
  useEffect(() => {
    const token = seq;
    const flag = busy;
    read();
    return () => { token.current++; flag.current = false; }; // another event or account, or leaving the screen: the older answer is ignored
  }, [read]);

  const b = h.body;
  const status = !signedIn ? "" : h.busy && b ? "Refreshing…" : h.busy || (!b && !h.failed && !h.refused) ? "Loading…" : "";
  return (
    <div className="mx-auto w-full min-w-0 max-w-4xl px-4 py-6 sm:px-6 flex flex-col gap-6" data-brief>
      <p className={`text-console-sm text-muted ${WRAP}`}>What the next caller needs at a glance. It is a summary: it does not hand over control. To take over, use the live controls on the Run screen.</p>
      <div><Button size="sm" variant="secondary" aria-disabled={h.busy || !signedIn} onClick={read}>Refresh</Button></div>
      <p role="status" className={status ? "text-console-sm text-muted" : "sr-only"}>{status || (b && !h.failed ? `Brief up to date as of ${when(b.generatedAt)}.` : "")}</p>
      {userId === null && <p role="alert" className="text-console-sm text-muted">You&apos;re signed out. Sign in to see the brief.</p>}
      {h.refused && <p role="alert" className={`text-console-sm text-muted ${WRAP}`}>You don&apos;t have access to the brief for this event. What was loaded has been removed.</p>}
      {signedIn && !b && h.failed && <p role="alert" className={`text-console-sm text-status-red ${WRAP}`}>{h.failed} Couldn&apos;t read the brief. That is not the same as nothing to report. <button type="button" className="underline cursor-pointer" onClick={read}>Try again</button></p>}
      {b && (
        <>
          {h.failed && <p role="alert" data-brief-failed className={`text-console-sm text-status-red ${WRAP}`}>Refresh failed: {h.failed} Showing the brief last read at {when(b.generatedAt)}, which may be out of date. <button type="button" className="underline cursor-pointer" onClick={read}>Try again</button></p>}
          <p className={`text-console-meta text-muted-2 ${WRAP}`} data-read-at={b.generatedAt} data-stale={h.failed ? "true" : "false"}>{h.failed ? `Last good read ${when(b.generatedAt)} (stale).` : `Read ${when(b.generatedAt)}.`} It can already be out of date.</p>
          {b.handover ? (
            <section aria-label="Handover brief" data-handover className="flex min-w-0 flex-col gap-3">
              <h1 className="text-console-title text-primary">Handover brief</h1>
              <p className={`text-console-md text-primary ${WRAP}`} data-takes-control="false">{b.handover.headline}</p>
              {b.handover.sections.map((s) => (
                <div key={s.title} className="min-w-0"><h2 className={`text-console-label uppercase tracking-wide text-muted-2 ${WRAP}`}>{s.title}</h2><ul className={`mt-1 list-disc pl-5 text-console-sm text-primary ${WRAP}`}>{s.lines.map((l, i) => <li key={i} className={WRAP}>{l}</li>)}</ul></div>
              ))}
              <ul className={`list-disc pl-5 text-console-meta text-muted-2 ${WRAP}`}>{b.handover.unknown.map((u, i) => <li key={i} className={WRAP}>{u}</li>)}</ul>
            </section>
          ) : <p className="text-console-sm text-muted" data-handover-missing>The handover brief isn&apos;t available in this reply.</p>}
          <section aria-label="Executive overview" data-executive className="flex min-w-0 flex-col gap-3">
            <h2 className="text-console-title text-primary">Executive overview</h2>
            {b.executive === null ? <p className={`text-console-sm text-muted ${WRAP}`}>{b.executiveNote}</p> : (
              <>
                <p className={`text-console-md text-primary ${WRAP}`}>{b.executive.headline}</p>
                <div className="min-w-0"><h3 className="text-console-label uppercase tracking-wide text-muted-2">Material risk</h3>
                  {b.executive.risks.length > 0 && <ul className={`mt-1 list-disc pl-5 text-console-sm text-primary ${WRAP}`}>{b.executive.risks.map((r, i) => <li key={i} className={WRAP}>{r.text} <span className="text-muted-2">Owner: {r.owner}</span></li>)}</ul>}
                  {b.executive.risks.length === 0 && !b.executive.riskNote && <p className={`text-console-sm text-muted ${WRAP}`}>No critical need or serious incident is recorded. That is only as complete as what was recorded.</p>}
                  {b.executive.riskNote && <p className={`mt-1 text-console-sm text-status-red ${WRAP}`} data-risk-note>{b.executive.riskNote}</p>}
                </div>
                <div className="min-w-0"><h3 className="text-console-label uppercase tracking-wide text-muted-2">Approvals</h3>
                  <p className={`text-console-sm text-muted ${WRAP}`}>{b.recordedApprovals === null ? "Recorded approvals couldn't be read." : b.recordedApprovals.length === 0 ? "No approval is recorded on any issued version." : `${b.recordedApprovals.length} recorded on issued versions: ${b.recordedApprovals.map((a) => `${a.by ?? "someone"}${a.affectedCues ? ` (${a.affectedCues} cues)` : ""}`).join("; ")}.`}</p>
                  <p className={`text-console-sm text-muted ${WRAP}`} data-approval-requests>{b.executive.approvalsTracked ? `${b.executive.approvals.length} request${b.executive.approvals.length === 1 ? "" : "s"} waiting.` : "Requests still waiting for approval: not tracked here, so none are listed. That is not the same as none waiting."}</p>
                </div>
                <div className="min-w-0"><h3 className="text-console-label uppercase tracking-wide text-muted-2">Finish</h3><p className={`text-console-sm text-muted ${WRAP}`}>{b.executive.forecast.text} {b.forecastBasis}</p></div>
                <div className="min-w-0"><h3 className="text-console-label uppercase tracking-wide text-muted-2">Money</h3><p className={`text-console-sm text-muted ${WRAP}`}>{b.executive.finance}</p></div>
              </>
            )}
          </section>
          {b.unavailable.length > 0 && <section aria-label="What is not shown" data-unavailable className="min-w-0"><h2 className="text-console-label uppercase tracking-wide text-muted-2">Not shown here</h2><ul className={`mt-1 list-disc pl-5 text-console-meta text-muted-2 ${WRAP}`}>{b.unavailable.map((u, i) => <li key={i} className={WRAP}>{u}</li>)}</ul></section>}
        </>
      )}
    </div>
  );
}
