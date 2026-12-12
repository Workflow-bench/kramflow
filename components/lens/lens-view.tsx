"use client";

import { LoadingState } from "@/components/ui/loading-state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useEventStore } from "@/lib/store";
import { boundedJson } from "@/lib/use-readiness";
import { useRovingTabs } from "@/lib/use-roving-tabs";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import type { Lens, LensChange } from "@/lib/domain/department-lens";

interface Reply { ok: true; departments: { id: string; label: string }[]; dept: string; shows: { id: string; label: string }[]; show: string; lens: Lens | null; changes: LensChange[]; basis: string | null; disclaimer: string | null }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isStr = (v: unknown): v is string => typeof v === "string";
/** The shape this screen draws from. Anything else (an HTML error page, a partial body) is treated as a failed read, never as "nothing to show". */
function parseReply(d: unknown): Reply | null {
  if (!isObj(d) || d.ok !== true || !Array.isArray(d.departments) || !Array.isArray(d.shows)) return null;
  if (!d.departments.every((x) => isObj(x) && isStr(x.id) && isStr(x.label)) || !d.shows.every((x) => isObj(x) && isStr(x.id) && isStr(x.label))) return null;
  if (d.lens !== null && d.lens !== undefined) {
    const l = d.lens;
    if (!isObj(l) || !isStr(l.show) || !Array.isArray(l.rows)) return null;
    const rowOk = (x: unknown) => isObj(x) && isStr(x.id) && isStr(x.title) && typeof x.order === "number" && Array.isArray(x.items) && Array.isArray(x.flags) && Array.isArray(x.media) && x.items.every((i) => isObj(i) && isStr(i.label) && isStr(i.text));
    if (!l.rows.every(rowOk)) return null;
  }
  return { ok: true, departments: d.departments as Reply["departments"], dept: isStr(d.dept) ? d.dept : "", shows: d.shows as Reply["shows"], show: isStr(d.show) ? d.show : "", lens: (d.lens ?? null) as Lens | null, changes: Array.isArray(d.changes) ? (d.changes as LensChange[]) : [], basis: isStr(d.basis) ? d.basis : null, disclaimer: isStr(d.disclaimer) ? d.disclaimer : null };
}

/** What the screen holds. `data.key` is the department/show the data was ASKED for; it is only presented as current while it equals the current choice. */
interface Held { data: { key: string; r: Reply } | null; /** the last read of the current view failed, so `data` may be out of date */ stale: boolean; /** the choice whose read failed with nothing to fall back on */ failed: string | null; refused: boolean }
const EMPTY: Held = { data: null, stale: false, failed: null, refused: false };
const POLL_MS = 20_000;
const tabDomId = (id: string) => `lens-tab-${id}`;

// A department's view of a show (KF-146, 405, 406, 407, 408, 409). Read only. The LIVE position is shown where the show is; the REVIEW position is a separate,
// local cursor for reading ahead or back. Moving it records nothing, fires nothing and never becomes an actual.
// One read lifecycle: every answer is fenced by event, account, request generation and the chosen department/show; each read is bounded (headers AND body);
// a poll never starts while a read is still outstanding; a refused read removes what was loaded; a failed one keeps only the SAME view, labelled as possibly out of date.
export function LensView({ eventId, initialDept }: { eventId: string; initialDept: string | null }) {
  const userId = useNavPrefs().userId;
  const ident = `${eventId}|${userId ?? ""}`;
  const [forIdent, setForIdent] = useState(ident);
  const [dept, setDept] = useState<string | null>(initialDept);
  const [showId, setShowId] = useState<string | null>(null);
  const [held, setHeld] = useState<Held>(EMPTY);
  const [review, setReview] = useState<{ id: string; title: string } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const { state } = useEventStore();
  const seq = useRef(0);
  const busy = useRef(false);
  if (forIdent !== ident) { // another event or account: nothing of the previous one is shown and its in-flight read is ignored
    setForIdent(ident);
    setHeld(EMPTY);
    setReview(null);
    setDept(initialDept);
    setShowId(null);
  }
  const key = `${dept ?? ""}|${showId ?? ""}`;

  const read = useCallback(() => {
    const mine = ++seq.current;
    busy.current = true;
    const qs = new URLSearchParams({ ...(dept ? { dept } : {}), ...(showId ? { sessionId: showId } : {}) });
    const fail = () => { if (mine === seq.current) setHeld((cur) => (cur.data && cur.data.key === key ? { ...cur, stale: true } : { ...cur, failed: key })); };
    return boundedJson(`/api/events/${encodeURIComponent(eventId)}/lens?${qs}`)
      .then((res) => {
        if (mine !== seq.current) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) { setHeld({ ...EMPTY, refused: true }); return; }
        const r = res.ok ? parseReply(res.json) : null;
        if (!r) { fail(); return; }
        setHeld({ data: { key, r }, stale: false, failed: null, refused: false });
      })
      .catch(fail)
      .finally(() => { if (mine === seq.current) busy.current = false; });
  }, [eventId, dept, showId, key]);
  useEffect(() => {
    const token = seq;
    const flag = busy;
    void read();
    return () => { token.current++; flag.current = false; }; // a newer choice, another identity, or leaving the screen: the older answer is ignored
  }, [read, ident]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible" && !busy.current) void read(); }, POLL_MS);
    return () => clearInterval(t);
  }, [read]);

  const chrome = held.data?.r ?? null;
  const current = held.data && held.data.key === key ? held.data.r : null;
  const deptIds = useMemo(() => (chrome ? chrome.departments.map((d) => d.id) : []), [chrome]);
  const selectedDept = dept ?? chrome?.dept ?? "";
  // Manual activation: the arrow keys move focus only (so a slow read is never triggered by passing over a tab); Enter or Space on a tab chooses it.
  const tabKeys = useRovingTabs<string>({ ids: deptIds, value: focusId && deptIds.includes(focusId) ? focusId : selectedDept, onChange: setFocusId, domId: tabDomId });
  const choose = (id: string) => { setDept(id); setFocusId(id); setReview(null); };

  if (held.refused) return <p className="p-6 text-console-sm text-status-red [overflow-wrap:anywhere]" role="alert">You can no longer see this view. What was loaded has been removed. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>;
  if (!chrome) {
    if (held.failed !== null) return <p className="p-6 text-console-sm text-status-red [overflow-wrap:anywhere]" role="alert">Couldn&apos;t load this view. That is not &ldquo;nothing to show&rdquo;. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>;
    return <LoadingState />;
  }
  const r = current;
  const selectedLabel = chrome.departments.find((d) => d.id === selectedDept)?.label ?? "this department";
  const pickedShow = showId ?? chrome.show;

  const rows = r?.lens?.rows ?? [];
  const liveOrder = r?.lens && state.activeSessionId === r.show ? state.progressBySession[r.show]?.currentOrder ?? null : null;
  const reviewIdx = review ? rows.findIndex((x) => x.id === review.id) : -1;
  const cursor = reviewIdx >= 0 ? rows[reviewIdx] : null;
  const reviewLost = review !== null && !cursor;
  return (
    <main className="mx-auto w-full min-w-0 max-w-4xl px-4 py-5 sm:px-6" data-lens>
      <div role="tablist" aria-label="Departments" className="flex gap-1 overflow-x-auto" onKeyDown={tabKeys.onKeyDown}>
        {chrome.departments.map((d) => <button key={d.id} id={tabDomId(d.id)} role="tab" type="button" aria-selected={d.id === selectedDept} aria-controls="lens-panel" tabIndex={tabKeys.tabIndexFor(d.id)} onClick={() => choose(d.id)} className={`shrink-0 px-3 py-2 text-console-sm border-b-2 cursor-pointer min-h-[2.75rem] ${d.id === selectedDept ? "border-accent text-primary" : "border-transparent text-muted hover:text-primary"}`}>{d.label}</button>)}
      </div>
      {chrome.shows.length > 1 && (
        <label className="mt-3 flex max-w-xs flex-col gap-1 text-console-sm text-primary">Show
          <select className="min-h-10 rounded-control border border-line bg-raised px-2" value={pickedShow} onChange={(e) => { setShowId(e.target.value); setReview(null); }}>{chrome.shows.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        </label>
      )}
      <div id="lens-panel" role="tabpanel" aria-labelledby={tabDomId(selectedDept)} aria-busy={!r} data-lens-panel>
        {!r && held.failed === key && <p className="mt-4 text-console-sm text-status-red [overflow-wrap:anywhere]" role="alert">Couldn&apos;t load {selectedLabel} for this show. That is not &ldquo;nothing to show&rdquo;, and the previous view is hidden so it is not mistaken for this one. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>}
        {!r && held.failed !== key && <p className="mt-4 text-console-sm text-muted" role="status">Loading {selectedLabel}…</p>}
        {r && held.stale && <p className="mt-3 text-console-meta text-status-orange [overflow-wrap:anywhere]" role="status" data-lens-stale>Couldn&apos;t refresh this view. What is shown is from the last time it loaded and may be out of date. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>}
        {r && !r.lens && <div className="p-6"><EmptyState title="No show yet" body="Add a show and cues in Plan." /></div>}
        {r && r.lens && (
          <>
            <h1 className="mt-4 text-console-lg text-primary [overflow-wrap:anywhere]">{r.departments.find((d) => d.id === r.dept)?.label}: {r.lens.show}</h1>
            <p className="text-console-meta text-muted-2">Read only. {rows.length} cue{rows.length === 1 ? "" : "s"} with something for this department{r.lens.irrelevant > 0 ? `; ${r.lens.irrelevant} with nothing for it are not listed` : ""}.</p>
            {r.disclaimer && <p className="mt-1 text-console-meta text-muted-2 [overflow-wrap:anywhere]" data-disclaimer>{r.disclaimer}</p>}

            <section aria-label="Review position" className="mt-3 rounded-lg border border-line-soft p-3" data-review>
              <p className="text-console-meta text-status-orange"><strong>Review position — not live.</strong> Moving it records nothing and fires nothing.</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={rows.length === 0 || reviewIdx === 0} onClick={() => { const n = rows[reviewIdx < 0 ? 0 : Math.max(0, reviewIdx - 1)]; if (n) setReview({ id: n.id, title: n.title }); }}><ChevronLeft className="h-4 w-4" strokeWidth={2} />Previous</Button>
                <Button size="sm" variant="secondary" disabled={rows.length === 0 || reviewIdx === rows.length - 1} onClick={() => { const n = rows[reviewIdx < 0 ? 0 : Math.min(rows.length - 1, reviewIdx + 1)]; if (n) setReview({ id: n.id, title: n.title }); }}>Next<ChevronRight className="h-4 w-4" strokeWidth={2} /></Button>
                {review !== null && <Button size="sm" variant="ghost" onClick={() => setReview(null)}>Stop reviewing</Button>}
                <span className="min-w-0 text-console-sm text-muted [overflow-wrap:anywhere]" aria-live="polite" data-review-status>{cursor ? `Reviewing ${cursor.order}. ${cursor.title}` : reviewLost ? `“${review?.title}” is no longer in this list (removed, cut, or nothing left for this department). Nothing else was selected in its place.` : "Not reviewing"}{liveOrder !== null ? ` · Live: cue ${liveOrder}` : ""}</span>
              </div>
            </section>

            {r.changes.length > 0 && (
              <section aria-label="Changes since the last issue" className="mt-3 rounded-lg border border-status-orange/40 p-3" data-changes>
                <h2 className="text-console-label uppercase tracking-wide text-muted-2">Changed since the last issued version</h2>
                <ul className="mt-1 text-console-sm text-muted [overflow-wrap:anywhere]">{r.changes.map((c, i) => <li key={i}><span className="text-primary">{c.name}</span>: {c.text}</li>)}</ul>
              </section>
            )}
            {r.basis && <p className="mt-2 text-console-meta text-muted-2 [overflow-wrap:anywhere]">{r.basis}</p>}

            <ol className="mt-4 flex min-w-0 flex-col gap-3">
              {rows.map((row) => {
                const isLive = liveOrder === row.order;
                return (
                  <li key={row.id} data-cue={row.id} aria-current={isLive ? "true" : undefined} className={`min-w-0 rounded-panel border px-4 py-3 ${isLive ? "border-status-green" : cursor?.id === row.id ? "border-accent" : "border-line-soft"}`}>
                    {row.sectionLabel && <p className="text-console-label uppercase text-muted-2 [overflow-wrap:anywhere]">{row.sectionLabel}</p>}
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="tnum text-console-md text-muted-2">{row.order}.</span>
                      <h2 className="min-w-0 text-console-md text-primary [overflow-wrap:anywhere]">{row.title}</h2>
                      {isLive && <span className="text-console-label uppercase text-status-green">Live now</span>}
                      {cursor?.id === row.id && <span className="text-console-label uppercase text-accent">Reviewing</span>}
                      <button type="button" className="ml-auto inline-flex items-center min-h-6 [@media(pointer:coarse)]:min-h-11 text-console-meta underline cursor-pointer text-muted" onClick={() => setReview({ id: row.id, title: row.title })}>Review from here</button>
                    </div>
                    {row.flags.map((f) => <p key={f} className="text-console-sm text-status-orange [overflow-wrap:anywhere]">{f}</p>)}
                    {row.items.length > 0 && <dl className="mt-1 grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-0.5 text-console-sm sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)] sm:gap-y-1">{row.items.map((it) => <div key={it.label} className="contents"><dt className="mt-1 text-muted-2 [overflow-wrap:anywhere] sm:mt-0">{it.label}</dt><dd className="text-primary [overflow-wrap:anywhere]">{it.text}</dd></div>)}</dl>}
                    {row.media.map((m) => (
                      <p key={m.name + m.version} className="mt-1 text-console-sm text-muted [overflow-wrap:anywhere]">
                        <strong className="text-primary">{m.name}</strong> v{m.version} — {m.approved ? "approved for this version" : <span className="text-status-orange">not approved for this version</span>}{m.source ? ` · from ${m.source}` : ""}{m.destination ? ` · plays on ${m.destination}` : ""}{m.inPoint || m.outPoint ? ` · in ${m.inPoint ?? "start"} / out ${m.outPoint ?? "end"}` : ""}{m.backup ? ` · backup: ${m.backup}${m.backupReady ? "" : " (not approved)"}` : " · no backup recorded"}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </main>
  );
}
