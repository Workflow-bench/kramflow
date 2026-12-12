// Readiness change receipts (KF-363): when something a confirmation depended on changes, tell its OWNER which earlier statement is now out of date and why, once, grouped per owner.
// Only meaningful invalidations count (the evaluator's own staleness reasons); a requirement that was never confirmed has no receipt, and a note-only edit is not an invalidation.
import type { Assertion, Evaluation, Requirement } from "@/lib/domain/requirements";

export interface Receipt { requirementId: string; title: string; owner: string | null; statement: string; why: string[]; sinceMs: number }
export function changeReceipts(reqs: readonly Requirement[], evals: ReadonlyMap<string, Evaluation>, assertions: readonly Assertion[]): { byOwner: Record<string, Receipt[]>; total: number } {
  const byOwner: Record<string, Receipt[]> = {};
  let total = 0;
  for (const r of reqs) {
    const e = evals.get(r.id);
    if (!e || e.state !== "stale" || r.removedAt) continue;
    const last = e.lastConfirmed;
    if (!last) continue; // never confirmed: nothing went stale
    const prior = assertions.filter((a) => a.requirementId === r.id && a.outcome === "confirmed").sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    const owner = r.ownerName ?? prior?.actorName ?? "Unassigned";
    (byOwner[owner] ??= []).push({ requirementId: r.id, title: r.title, owner: r.ownerName, statement: `${last.actorName} confirmed “${r.title}” (${last.stage.replace(/_/g, " ")})`, why: e.reasons, sinceMs: e.sinceMs });
    total += 1;
  }
  for (const k of Object.keys(byOwner)) byOwner[k].sort((a, b) => a.sinceMs - b.sinceMs);
  return { byOwner, total };
}
