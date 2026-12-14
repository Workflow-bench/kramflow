"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { boundedRead } from "@/lib/bounded-read";
import { useSessionIdentity } from "@/lib/readiness-cache";
import type { AckReport, IssuedVsRun, ResourceExceptions, ReportMeta } from "@/lib/plan/reports";

type Which = "issued-vs-run" | "acknowledgements" | "resource-exceptions";
type Report = IssuedVsRun | AckReport | ResourceExceptions;
const TITLES: Record<Which, string> = { "issued-vs-run": "Issued versus run", acknowledgements: "Acknowledgements", "resource-exceptions": "Resource exceptions" };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown): v is string | null => v === null || isStr(v);
const numOrNull = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isFinite(v));
const list = (v: unknown, ok: (x: Record<string, unknown>) => boolean) => Array.isArray(v) && v.every((x) => isObj(x) && ok(x));
const oneOf = (v: unknown, set: readonly string[]) => isStr(v) && set.includes(v);

/**
 * What this screen draws, per report kind. `{ ok: true }` or a report missing its metadata or rows is not a report: it is a failed read, never a blank or clean one.
 * Contract: the common metadata (asOf date, scope, basis, complete, limits) is required; `plannedCount` may be null (= the baseline is not known); `requirementId` may be absent.
 */
export function parseReport(kind: Which, d: unknown): Report | null {
  if (!isObj(d) || d.ok !== true || !isObj(d.report)) return null;
  const r = d.report;
  if (!isStr(r.asOf) || Number.isNaN(Date.parse(r.asOf)) || !isStr(r.scope) || !isStr(r.basis) || typeof r.complete !== "boolean" || !Array.isArray(r.limits) || !r.limits.every(isStr)) return null;
  if (kind === "issued-vs-run") {
    if (typeof r.performedCount !== "number" || !numOrNull(r.plannedCount ?? null)) return null;
    if (!list(r.rows, (x) => strOrNull(x.cueId) && isStr(x.name) && numOrNull(x.plannedOrder) && strOrNull(x.plannedStart) && numOrNull(x.performedAs) && strOrNull(x.actualStart) && strOrNull(x.actualEnd) && oneOf(x.status, ["performed", "repeated", "no arrival recorded", "not in the plan it followed"]) && typeof x.corrected === "boolean" && typeof x.outOfOrder === "boolean")) return null;
  } else if (kind === "acknowledgements") {
    const STATES = ["acknowledged", "opened", "delivered", "no record"];
    if (!numOrNull(r.version ?? null) || !isObj(r.counts) || !STATES.every((k) => typeof (r.counts as Record<string, unknown>)[k] === "number")) return null;
    if (!list(r.rows, (x) => isStr(x.who) && typeof x.hasAccount === "boolean" && oneOf(x.state, STATES) && strOrNull(x.at))) return null;
  } else {
    if (!list(r.rows, (x) => isStr(x.requirement) && isStr(x.kind) && oneOf(x.state, ["overridden", "flagged", "short", "stale", "unknown"]) && strOrNull(x.owner) && strOrNull(x.why) && strOrNull(x.by) && strOrNull(x.at) && (x.requirementId === undefined || strOrNull(x.requirementId)))) return null;
  }
  return r as unknown as Report;
}

/** What the screen holds. `idKey` is the event and signed-in account; `ctxKey` adds the report kind and show. A report is shown only while both still match the current choice. */
interface Held { idKey: string; ctxKey: string; report: Report | null; busy: boolean; /** the last attempt failed; `report` (if any) is the last good read for this same context */ failed: string | null; refused: boolean }
const empty = (idKey: string, ctxKey: string): Held => ({ idKey, ctxKey, report: null, busy: false, failed: null, refused: false });
const stamp = (iso: string) => new Date(iso).toLocaleString();

// The fixed operational reports (KF-415). Each says its scope, its basis, when it was read and whether it is complete; an incomplete report is flagged before its rows.
// One read lifecycle: every answer is fenced by event, signed-in account, report kind, show and request generation; a read is bounded (headers AND body); a second read never starts
// while one is outstanding; a refusal removes what was loaded; a failed refresh keeps only the SAME context's last good report, labelled stale with its own read time.
export function OperationalReports({ eventId, shows, showsStatus = "ready" }: { eventId: string; shows: { id: string; label: string }[]; showsStatus?: "loading" | "error" | "ready" }) {
  const userId = useSessionIdentity();
  const signedIn = typeof userId === "string";
  const idKey = `${eventId}|${signedIn ? userId : ""}`;
  const [which, setWhich] = useState<Which>("issued-vs-run");
  const [picked, setPicked] = useState("");
  const needsShow = which === "issued-vs-run";
  // The show actually in use: the person's choice while it is still one of THIS event's shows, otherwise the first show; "" only while there is none. Never an empty or foreign id.
  const show = shows.some((s) => s.id === picked) ? picked : shows[0]?.id ?? "";
  const ctxKey = `${idKey}|${which}|${needsShow ? show : ""}`;
  const canRead = signedIn && (!needsShow || show !== "");
  const [held, setHeld] = useState<Held>(() => empty(idKey, ctxKey));
  const seq = useRef(0);
  const busy = useRef(false);
  if (held.idKey !== idKey) setHeld(empty(idKey, ctxKey)); // another event or account (or signed out): nothing of the previous one is shown and its in-flight read is ignored
  const h = held.idKey === idKey && held.ctxKey === ctxKey ? held : empty(idKey, ctxKey);

  const read = useCallback(() => {
    if (!canRead || busy.current) return; // one read at a time
    const mine = ++seq.current;
    busy.current = true;
    const put = (f: (cur: Held) => Held) => { if (mine === seq.current) setHeld((cur) => f(cur.idKey === idKey && cur.ctxKey === ctxKey ? cur : empty(idKey, ctxKey))); };
    const fail = (text: string) => put((cur) => ({ ...cur, busy: false, failed: text }));
    put((cur) => ({ ...cur, busy: true }));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}/reports/${which}${which === "issued-vs-run" ? `?showId=${encodeURIComponent(show)}` : ""}`)
      .then((res) => {
        if (mine !== seq.current) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) { put(() => ({ ...empty(idKey, ctxKey), refused: true })); return; }
        const rep = res.ok ? parseReport(which, res.json) : null;
        if (!rep) { fail(res.ok ? "The reply wasn't in the expected form." : "The server couldn't give this report."); return; }
        put(() => ({ idKey, ctxKey, report: rep, busy: false, failed: null, refused: false }));
      })
      .catch((e) => fail(e instanceof Error && e.name === "AbortError" ? "No answer in time." : "Couldn't reach the server."))
      .finally(() => { if (mine === seq.current) busy.current = false; });
  }, [eventId, which, show, canRead, idKey, ctxKey]);
  useEffect(() => {
    const token = seq;
    const flag = busy;
    read();
    return () => { token.current++; flag.current = false; }; // another choice, event or account, or leaving the screen: the older answer is ignored
  }, [read]);

  const rep = h.report;
  const meta = rep as ReportMeta | null;
  const noShow = signedIn && needsShow && show === "";
  const status = !signedIn ? "" : h.busy && rep ? "Refreshing…" : h.busy || (canRead && !rep && !h.failed && !h.refused) ? "Loading…" : "";
  return (
    <div className="mx-auto w-full min-w-0 max-w-5xl px-fit-4 py-6 sm:px-6 flex flex-col gap-4 [&_p]:[overflow-wrap:anywhere]" data-reports>
      <div role="group" aria-label="Reports" className="flex flex-wrap gap-2">
        {(Object.keys(TITLES) as Which[]).map((k) => <button key={k} type="button" aria-pressed={which === k} onClick={() => setWhich(k)} className={`min-h-9 [@media(pointer:coarse)]:min-h-11 max-w-full rounded-full border px-fit-3 py-1 text-center text-console-sm [overflow-wrap:anywhere] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${which === k ? "bg-raised text-primary border-line" : "border-line-soft text-muted"}`}>{TITLES[k]}</button>)}
      </div>
      {needsShow && shows.length > 0 && <label className="flex max-w-sm min-w-0 flex-col gap-1 text-console-sm text-primary">Show<select className="min-h-10 min-w-0 rounded-control border border-line bg-raised px-2" value={show} onChange={(e) => setPicked(e.target.value)}>{shows.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>}
      {noShow && showsStatus === "loading" && <p role="status" className="text-console-sm text-muted" data-shows-state="loading">Loading the shows…</p>}
      {noShow && showsStatus === "error" && <p role="alert" className="text-console-sm text-status-red" data-shows-state="error">Couldn&apos;t load the list of shows. That is not the same as this event having none.</p>}
      {noShow && showsStatus === "ready" && <p role="status" className="text-console-sm text-muted" data-shows-state="empty">This event has no shows yet, so there is no run to compare.</p>}
      {userId === null && <p role="alert" className="text-console-sm text-muted">You&apos;re signed out. Sign in to see reports.</p>}
      <p role="status" className={status && !noShow ? "text-console-sm text-muted" : "sr-only"}>{noShow ? "" : status || (rep && !h.failed ? `Report up to date as of ${stamp(rep.asOf)}.` : "")}</p>
      {h.refused && <p role="alert" className="text-console-sm text-muted">You don&apos;t have access to this report. What was loaded has been removed.</p>}
      {canRead && !rep && h.failed && <p role="alert" className="text-console-sm text-status-red">{h.failed} Couldn&apos;t read this report. That is not the same as nothing to report. <button type="button" className="underline cursor-pointer" onClick={read}>Try again</button></p>}
      {rep && meta && (
        <>
          {h.failed && <p role="alert" data-report-failed className="text-console-sm text-status-red">Refresh failed: {h.failed} Showing the report last read at {stamp(meta.asOf)}, which may be out of date. <button type="button" className="underline cursor-pointer" onClick={read}>Try again</button></p>}
          <section aria-label="About this report" className="min-w-0 rounded-control border border-line-soft p-3 text-console-sm text-muted [overflow-wrap:anywhere]" data-report-meta data-complete={String(meta.complete)} data-stale={String(!!h.failed)}>
            <p><span className="text-primary">Scope.</span> {meta.scope}</p>
            <p><span className="text-primary">Basis.</span> {meta.basis}</p>
            <p><span className="text-primary">{h.failed ? "Last good read." : "Read."}</span> {stamp(meta.asOf)}{h.failed ? " (stale)" : ""}</p>
            {!meta.complete && <p role="alert" className="font-medium text-status-orange" data-incomplete>This report is incomplete. Do not read a missing row as a finding.</p>}
            <ul className="mt-1 list-disc pl-5 text-console-meta text-muted-2 [overflow-wrap:anywhere]">{meta.limits.map((l, i) => <li key={i} className="min-w-0 [overflow-wrap:anywhere]">{l}</li>)}</ul>
          </section>
          {which === "issued-vs-run" && <RowsTable title={TITLES[which]} width="min-w-[44rem]" head={["Cue", "Planned start", "Actual start", "Actual end", "Result"]} rows={(rep as IssuedVsRun).rows.map((x) => [x.name, x.plannedStart ?? "", x.actualStart ?? "", x.actualEnd ?? "", `${x.status}${x.outOfOrder ? ", out of order" : ""}${x.corrected ? ", corrected" : ""}`])} empty={(rep as IssuedVsRun).plannedCount === null ? "Nothing was compared: the plan this run followed is not known." : "No cues to compare."} />}
          {which === "acknowledgements" && <><p className="text-console-sm text-muted">{Object.entries((rep as AckReport).counts).map(([k, v]) => `${v} ${k}`).join(" · ")}</p><RowsTable title={TITLES[which]} width="min-w-[36rem]" head={["Person", "Account", "State", "When"]} rows={(rep as AckReport).rows.map((x) => [x.who, x.hasAccount ? "yes" : "no account", x.state, x.at ?? ""])} empty="Nobody on the roster." /></>}
          {which === "resource-exceptions" && <RowsTable title={TITLES[which]} width="min-w-[64rem]" head={["Requirement", "Kind", "State", "Owner", "Why", "Accepted by", "When"]} rows={(rep as ResourceExceptions).rows.map((x) => [x.requirement, x.kind, x.state, x.owner ?? "", x.why ?? "", x.by ?? "", x.at ?? ""])} empty="No exceptions are listed." />}
        </>
      )}
      <div><Button size="sm" variant="secondary" aria-disabled={h.busy || !canRead} onClick={read}>Refresh</Button></div>
    </div>
  );
}

// A table keeps every column readable: it has a minimum width (in rem, so it grows with the person's text size) inside a labelled, keyboard-focusable scroll region, headers never
// wrap into each other, and cell text wraps rather than clipping. Nothing is hidden and the text is never shrunk.
function RowsTable({ title, head, rows, empty, width }: { title: string; head: string[]; rows: string[][]; empty: string; width: string }) {
  if (rows.length === 0) return <p className="text-console-sm text-muted">{empty}</p>;
  return (
    <div role="region" tabIndex={0} aria-label={`${title} table, scrolls sideways on a narrow screen`} className="max-w-full overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" data-table-region>
      <table className={`w-full ${width} table-auto text-left text-console-sm`}><caption className="sr-only">{title}</caption><thead><tr>{head.map((x) => <th key={x} scope="col" className="whitespace-nowrap border-b border-line-soft px-2 py-1 text-console-label uppercase text-muted-2">{x}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="align-top">{r.map((c, j) => <td key={j} className="min-w-[6rem] border-b border-line-soft px-2 py-1 text-primary [overflow-wrap:anywhere]">{c}</td>)}</tr>)}</tbody></table>
    </div>
  );
}
