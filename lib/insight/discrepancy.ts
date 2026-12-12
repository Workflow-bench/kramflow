// Plan versus room (KF-362): what an external system COMMITS beside what people in the room OBSERVED, side by side. Disagreements are shown as disagreements: never averaged into
// one green state. Each side keeps its provenance and the person or system behind it. Pure.
import { provenanceOf, type Assertion, type Requirement } from "@/lib/domain/requirements";

export interface Side { who: string; says: string; at: string | null }
export interface Discrepancy { requirementId: string; title: string; kind: "source-vs-flag" | "source-unknown-vs-confirmed" | "source-stale-vs-confirmed"; commitment: Side; observation: Side; resolveWith: string }
export function discrepancies(reqs: readonly Requirement[], assertions: readonly Assertion[], nowMs: number): Discrepancy[] {
  const out: Discrepancy[] = [];
  for (const r of reqs) {
    if (r.removedAt || !r.source.system) continue; // only requirements with an external commitment can disagree with the room
    const latest = assertions.filter((a) => a.requirementId === r.id && a.outcome !== "withdrawn").sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (!latest) continue;
    const p = provenanceOf(r.source, nowMs);
    const commitment: Side = { who: r.source.system, says: p.label, at: r.source.syncedAt };
    const observation: Side = { who: latest.actorName, says: `${latest.outcome === "flagged" ? "flagged a problem" : latest.outcome === "confirmed" ? "confirmed" : latest.outcome}${latest.note ? `: ${latest.note}` : ""}`, at: latest.at };
    const resolveWith = r.ownerName ?? "the requirement owner";
    if (latest.outcome === "flagged" && p.kind === "synced") out.push({ requirementId: r.id, title: r.title, kind: "source-vs-flag", commitment, observation, resolveWith });
    else if (latest.outcome === "confirmed" && (p.kind === "source-unknown" || p.kind === "never-synced")) out.push({ requirementId: r.id, title: r.title, kind: "source-unknown-vs-confirmed", commitment, observation, resolveWith });
    else if (latest.outcome === "confirmed" && p.kind === "stale-source") out.push({ requirementId: r.id, title: r.title, kind: "source-stale-vs-confirmed", commitment, observation, resolveWith });
  }
  return out;
}
