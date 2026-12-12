// Change blast-radius preview (KF-364): what a proposed amendment to some cues would touch, on one surface. It lists only LINKS THE SYSTEM KNOWS (timing, requirements with
// their people, equipment, media, screens, acknowledgements) and says plainly where its coverage ends. It changes nothing.
import type { Impact } from "@/lib/domain/notify";
import type { Requirement } from "@/lib/domain/requirements";
import type { Session } from "@/lib/types";

export interface BlastRadius {
  timing: { recalculated: number; fixed: number; sentence: string };
  people: { label: string; via: string; hasAccount: boolean }[];
  equipment: string[];
  media: string[];
  screens: string;
  acknowledgements: { needAgain: number | null; sentence: string };
  unknown: string[];
}
export function blastRadius(input: { cueIds: readonly string[]; sessions: readonly Session[]; impact: Impact; requirements: readonly Pick<Requirement, "id" | "title" | "kind" | "removedAt">[]; acknowledgedNow: number | null; readinessKnown: boolean }): BlastRadius {
  const changed = new Set(input.cueIds);
  let recalculated = 0, fixed = 0;
  for (const s of input.sessions) {
    const ordered = [...s.items].filter((p) => p.status !== "cut").sort((a, b) => a.order - b.order);
    const first = ordered.findIndex((p) => changed.has(p.id));
    if (first < 0) continue;
    for (const p of ordered.slice(first + 1)) { if (changed.has(p.id)) continue; if (p.timeIsComputed) recalculated += 1; else fixed += 1; }
  }
  const touched = new Set(input.impact.departments.flatMap((d) => d.requirements.map((r) => r.id)));
  const reqs = input.requirements.filter((r) => touched.has(r.id) && !r.removedAt);
  const equipment = reqs.filter((r) => r.kind === "resource" || r.kind === "space").map((r) => r.title);
  const media = reqs.filter((r) => r.kind === "media" || r.kind === "document").map((r) => r.title);
  return {
    timing: { recalculated, fixed, sentence: recalculated + fixed === 0 ? "No later cue in these shows follows the changed ones." : `${recalculated} later cue${recalculated === 1 ? "" : "s"} recalculate${recalculated === 1 ? "s" : ""} their start time; ${fixed} later cue${fixed === 1 ? " has a" : "s have"} fixed start time${fixed === 1 ? "" : "s"} that will not move (check for gaps or overlap).` },
    people: input.impact.people.map((p) => ({ label: p.label, via: p.via, hasAccount: !!p.userId })),
    equipment, media,
    screens: "Every screen showing these shows updates on its next refresh (screens follow the plan; what each may see is unchanged).",
    acknowledgements: input.acknowledgedNow === null ? { needAgain: null, sentence: "Who has acknowledged the current version is not known here." } : { needAgain: input.acknowledgedNow, sentence: `${input.acknowledgedNow} ${input.acknowledgedNow === 1 ? "person has" : "people have"} acknowledged the current version and would be asked to acknowledge the next one if this change matters to them.` },
    unknown: [...(input.readinessKnown ? [] : ["Show readiness isn't available, so requirements, people, equipment and media links are not listed."]), "Only requirements that were recorded are linked: anything nobody entered is not shown.", "Changes to a presenter's own plans outside KramFlow are not known."],
  };
}
