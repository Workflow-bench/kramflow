// "Why can this cue not proceed?" (KF-360): the chain from the cue to a named owner and one concrete next action. It uses only what the readiness model knows; where it does not
// know, the chain says so. It never says a cue is safe or unsafe: it states the unresolved requirements and who owns them.
import type { Blocker, Evaluation, Requirement } from "@/lib/domain/requirements";

export interface ChainStep { label: string; detail: string }
export interface Chain { cueId: string; blocked: boolean; steps: ChainStep[]; owner: string | null; nextAction: string | null; sentence: string }
export function blockerChain(cue: { id: string; title: string; order: number }, blockers: readonly Blocker[], reqs: ReadonlyMap<string, Requirement>, evals: ReadonlyMap<string, Evaluation>, sectionCueIds: Readonly<Record<string, readonly string[]>> = {}): Chain {
  const mine = blockers.filter((b) => b.cueIds.includes(cue.id) || (b.scope.level === "cue" && b.scope.id === cue.id) || (b.scope.level === "section" && b.scope.id && (sectionCueIds[b.scope.id] ?? []).includes(cue.id)));
  if (mine.length === 0) return { cueId: cue.id, blocked: false, steps: [{ label: `Cue ${cue.order}: ${cue.title}`, detail: "No critical requirement recorded against it is unresolved." }], owner: null, nextAction: null, sentence: "Nothing recorded is blocking this cue. That is not a safety check: only what has been entered is considered." };
  // The longest-open critical blocker leads the chain.
  const lead = [...mine].sort((a, b) => b.ageMinutes - a.ageMinutes)[0];
  const r = reqs.get(lead.requirementId);
  const e = evals.get(lead.requirementId);
  const steps: ChainStep[] = [
    { label: `Cue ${cue.order}: ${cue.title}`, detail: `${mine.length} critical requirement${mine.length === 1 ? " is" : "s are"} not resolved.` },
    { label: `${lead.title} (${lead.state})`, detail: lead.cause },
    ...(e && e.shortBy > 0 ? [{ label: "Places", detail: `${e.assignedCount} filled, ${e.shortBy} short.` }] : []),
    { label: "Evidence", detail: lead.evidence ?? "Nobody has said anything about it yet." },
    { label: "Owner", detail: lead.owner ?? (r?.ownerUserId ? "An account owns it but no name is recorded." : "Nobody is named as owner.") },
  ];
  return { cueId: cue.id, blocked: true, steps, owner: lead.owner, nextAction: lead.nextAction, sentence: `Cue ${cue.order} is held up by “${lead.title}” (${lead.cause.toLowerCase()}). ${lead.owner ? `${lead.owner} owns it.` : "Nobody is named as owner."} Next: ${lead.nextAction || "decide who resolves it"}.` };
}
