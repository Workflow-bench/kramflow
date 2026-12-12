"use client";

import { useMemo } from "react";
import { blockerChain } from "@/lib/insight/blocker-chain";
import { discrepancies } from "@/lib/insight/discrepancy";
import { changeReceipts } from "@/lib/insight/receipts";
import type { Env } from "@/components/readiness/env";

// Three explanations that sit beside the blockers (KF-360, 362, 363). They only restate what the readiness model already knows, in the order a person needs it; where it does not
// know, they say so. None changes a status, approves anything or claims a cue is safe.
export function InsightPanels({ env }: { env: Env }) {
  const { view, snap, nowMs } = env;
  const reqs = useMemo(() => new Map(snap.requirements.map((r) => [r.id, r])), [snap.requirements]);
  const chains = useMemo(() => {
    const cueIds = [...new Set(view.focus.imminent.flatMap((b) => b.cueIds))].slice(0, 5);
    const secs = Object.fromEntries(Object.values(view.sections).map((s) => [s.id, s.activeCueIds]));
    return cueIds.map((id) => view.cues[id]).filter(Boolean).map((c) => blockerChain({ id: c.id, title: c.title, order: c.order }, view.blockers, reqs, view.evals, secs));
  }, [view, reqs]);
  const disc = useMemo(() => discrepancies(snap.requirements, snap.assertions, nowMs), [snap.requirements, snap.assertions, nowMs]);
  const rec = useMemo(() => changeReceipts(view.active, view.evals, snap.assertions), [view.active, view.evals, snap.assertions]);
  if (chains.length === 0 && disc.length === 0 && rec.total === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-insights>
      {chains.length > 0 && (
        <details className="rounded-panel border border-line-soft px-4 py-2" data-blocker-chains>
          <summary className="cursor-pointer text-console-sm text-primary">Why can&apos;t these cues proceed? ({chains.length})</summary>
          <ul className="mt-2 flex flex-col gap-3">{chains.map((c) => (
            <li key={c.cueId} className="text-console-sm text-muted"><p className="text-primary">{c.sentence}</p><ol className="mt-1 list-decimal pl-5 text-console-meta">{c.steps.map((s, i) => <li key={i}><strong>{s.label}:</strong> {s.detail}</li>)}</ol></li>
          ))}</ul>
          <p className="mt-2 text-console-meta text-muted-2">This lists what has been recorded. It is not a safety check or a certification.</p>
        </details>
      )}
      {disc.length > 0 && (
        <details className="rounded-panel border border-status-orange/40 px-4 py-2" data-discrepancies open>
          <summary className="cursor-pointer text-console-sm text-primary">Plan and room disagree ({disc.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">{disc.map((d) => (
            <li key={d.requirementId} className="grid gap-2 text-console-sm sm:grid-cols-2">
              <p className="sm:col-span-2 text-primary">{d.title}</p>
              <p className="rounded-control border border-line-soft px-2 py-1"><span className="block text-console-label uppercase text-muted-2">The system says</span>{d.commitment.who}: {d.commitment.says}</p>
              <p className="rounded-control border border-line-soft px-2 py-1"><span className="block text-console-label uppercase text-muted-2">The room says</span>{d.observation.who} {d.observation.says}</p>
              <p className="sm:col-span-2 text-console-meta text-muted-2">Not averaged. {d.resolveWith} resolves it.</p>
            </li>
          ))}</ul>
        </details>
      )}
      {rec.total > 0 && (
        <details className="rounded-panel border border-line-soft px-4 py-2" data-receipts>
          <summary className="cursor-pointer text-console-sm text-primary">Confirmations that went out of date ({rec.total})</summary>
          {Object.entries(rec.byOwner).map(([owner, list]) => (
            <div key={owner} className="mt-2"><p className="text-console-label uppercase text-muted-2">{owner}</p><ul className="text-console-sm text-muted">{list.map((r) => <li key={r.requirementId}>{r.statement} is out of date: {r.why[0] ?? "something it depended on changed"}</li>)}</ul></div>
          ))}
        </details>
      )}
    </div>
  );
}
