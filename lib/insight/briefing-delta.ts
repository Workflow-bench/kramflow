// "What changed since my briefing?" (KF-359). For a person: the consequential changes since the version they last acknowledged, narrowed to what touches THEM (their own cues,
// and the fields of their department), each with what is required of them. A change that touches their calls is never filtered out. Pure.
import type { CueChange, PlanDiff } from "@/lib/plan/diff";
import { DEPT_DIFF_FIELDS, type DepartmentId } from "@/lib/domain/department-lens";

export interface Audience { cueIds: ReadonlySet<string>; department?: DepartmentId | null; /** The person runs the show, or edits the plan: they need every consequential change. */ everything?: boolean }
export interface DeltaItem { cueId: string; name: string; text: string; consequential: boolean; action: string | null }
export interface Delta { items: DeltaItem[]; reackRequired: boolean; hiddenMinor: number; summary: string }
const show = (v: unknown) => (v === null || v === "" || v === undefined ? "none" : String(v));

export function briefingDelta(diff: PlanDiff | null, a: Audience): Delta {
  if (!diff) return { items: [], reackRequired: false, hiddenMinor: 0, summary: "Nothing to compare with." };
  const deptFields = a.department ? new Set<string>(DEPT_DIFF_FIELDS[a.department]) : null;
  const items: DeltaItem[] = [];
  let hiddenMinor = 0;
  for (const c of diff.cues as CueChange[]) {
    const mine = a.everything || a.cueIds.has(c.cueId);
    if (c.kind === "changed") {
      for (const f of c.fields) {
        const relevant = mine || (deptFields !== null && deptFields.has(f.field));
        if (!relevant) continue;
        if (!f.consequential && !a.everything) { hiddenMinor += 1; continue; }
        items.push({ cueId: c.cueId, name: c.name, text: `${f.label}: ${show(f.before)} → ${show(f.after)}`, consequential: f.consequential, action: f.consequential && mine ? "Check this against your call, then acknowledge the new version." : null });
      }
    } else if (mine || a.everything) {
      const text = c.kind === "added" ? "New cue." : c.kind === "removed" ? "Removed from the plan." : `Moved from position ${c.fromPosition} to ${c.toPosition}.`;
      items.push({ cueId: c.cueId, name: c.name, text, consequential: true, action: mine ? "Check your call, then acknowledge the new version." : null });
    }
  }
  const reack = items.some((i) => i.consequential && i.action);
  const n = items.length;
  return { items, reackRequired: reack, hiddenMinor, summary: n === 0 ? `Nothing that affects you changed${hiddenMinor ? ` (${hiddenMinor} small edit${hiddenMinor === 1 ? "" : "s"} not shown)` : ""}.` : `${n} change${n === 1 ? "" : "s"} since the version you acknowledged${reack ? ", and you need to acknowledge the new one" : ""}.` };
}
