"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { boundedRead } from "@/lib/bounded-read";
import { isRefusal } from "@/lib/readiness-cache";
import { parseBriefing, type BriefingDelta } from "@/components/readiness/my-call-parse";
import { horizonFor, HORIZON_CHOICES, type HorizonItem } from "@/lib/insight/horizon";
import type { NextCall } from "@/lib/domain/requirements";
import type { MyAppearance } from "@/lib/domain/personal";

const WRAP = "min-w-0 max-w-full [overflow-wrap:anywhere]";
type Brief = { s: "loading" } | { s: "ok"; delta: BriefingDelta } | { s: "error"; why: string };

// Two cards on My call: what changed since the version you last acknowledged (KF-359) and a short horizon of what matters to you soon (KF-361). Both only read. This view is mounted for ONE
// account and ONE event (its parent is keyed by both), and its read is bounded, validated and ignored once it is stale or unmounted.
export function MyInsight({ eventId, calls, appearances, nowMs, changed }: { eventId: string; calls: NextCall[]; appearances: MyAppearance[]; nowMs: number; changed: { sentence: string }[] }) {
  const [brief, setBrief] = useState<Brief>({ s: "loading" });
  const [span, setSpan] = useState<number>(10);
  const seq = useRef(0);
  const readBrief = useCallback(() => {
    const mine = ++seq.current;
    setBrief((b) => (b.s === "ok" ? b : { s: "loading" }));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}/briefing`)
      .then(({ status, ok, json }) => {
        if (mine !== seq.current) return;
        if (isRefusal(status)) return setBrief({ s: "error", why: "You don't have access to this." });
        const d = ok ? parseBriefing(json) : null;
        setBrief(d ? { s: "ok", delta: d } : (b) => (b.s === "ok" ? { ...b } : { s: "error", why: ok ? "The answer wasn't in a form this page can use." : `The server answered ${status}.` }));
      })
      .catch((e) => { if (mine === seq.current) setBrief((b) => (b.s === "ok" ? b : { s: "error", why: e instanceof DOMException && e.name === "AbortError" ? "The server took too long to answer." : "The server couldn't be reached." })); });
  }, [eventId]);
  useEffect(() => { const counter = seq; readBrief(); return () => { counter.current++; }; }, [readBrief]); // eslint-disable-line react-hooks/set-state-in-effect
  const items: HorizonItem[] = useMemo(() => [
    ...calls.filter((c) => c.callTime).map((c) => ({ kind: "call" as const, at: Date.parse(c.callTime as string), title: `${c.role}: call${c.callLocation ? ` at ${c.callLocation}` : ""}`, unresolved: c.responseOwed !== null })),
    ...appearances.filter((a) => a.start).map((a) => ({ kind: "cue" as const, at: Date.parse(a.start as string), title: a.cueTitle, detail: a.stepsNotCurrent.length ? "A prep step is out of date." : undefined, unresolved: a.stepsNotCurrent.length > 0 })),
    ...changed.map((c) => ({ kind: "change" as const, at: null, title: c.sentence, unresolved: true })),
  ], [calls, appearances, changed]);
  const h = horizonFor(items, nowMs, span);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-my-insight>
      <section aria-label="Since your last briefing" className="min-w-0 rounded-panel border border-line-soft px-4 py-3" data-briefing>
        <h2 className={`text-console-label uppercase tracking-wide text-muted-2 ${WRAP}`}>Since your last briefing</h2>
        {brief.s === "loading" && <p className="text-console-sm text-muted" role="status">Checking…</p>}
        {brief.s === "error" && <p role="alert" className={`text-console-sm text-status-red ${WRAP}`} data-briefing-failed>Couldn&apos;t work out what changed ({brief.why}). That is not &ldquo;nothing&rdquo;. <button type="button" className="underline cursor-pointer" onClick={readBrief}>Try again</button></p>}
        {brief.s === "ok" && <><p className={`text-console-sm text-primary ${WRAP}`}>{brief.delta.summary}</p>{brief.delta.items.length > 0 && <ul className="mt-1 text-console-sm text-muted">{brief.delta.items.map((i, k) => <li key={k} className={WRAP}><strong className="text-primary">{i.name}</strong>: {i.text}{i.action ? <span className={`block text-console-meta text-accent ${WRAP}`}>{i.action}</span> : null}</li>)}</ul>}</>}
      </section>
      <section aria-label="Your next minutes" className="min-w-0 rounded-panel border border-line-soft px-4 py-3" data-horizon>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className={`text-console-label uppercase tracking-wide text-muted-2 ${WRAP}`}>Your next {h.windowMinutes} minutes</h2>
          <label className="flex items-center gap-2 text-console-meta text-muted-2">Look ahead<select aria-label="Look ahead" className="min-h-9 rounded-control border border-line bg-surface px-2" value={span} onChange={(e) => setSpan(Number(e.target.value))}>{HORIZON_CHOICES.map((n) => <option key={n} value={n}>{n} min</option>)}</select></label></div>
        {h.empty && <p className={`text-console-sm text-muted ${WRAP}`}>{h.empty}</p>}
        {h.overdue.length > 0 && <ul className="mt-1 text-console-sm text-status-orange">{h.overdue.map((i, k) => <li key={k} className={WRAP}>Past due: {i.title}</li>)}</ul>}
        {h.upcoming.length > 0 && <ul className="mt-1 text-console-sm text-muted">{h.upcoming.map((i, k) => <li key={k} className={WRAP}>{i.at ? new Date(i.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Now"} · {i.title}</li>)}</ul>}
        <p className="mt-1 text-console-meta text-muted-2">Anything overdue stays on top, however far ahead you look.</p>
      </section>
    </div>
  );
}
