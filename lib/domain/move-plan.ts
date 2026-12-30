// Moving and deleting a group of cues (KF-060, 061): what the operation does to timing, structure and references, said BEFORE it is done. A moved cue keeps its identity, so everything
// that points at it (requirements, readiness, comments, timing roles, script blocks) keeps pointing at it. Pure.
export interface MoveSource { id: string; name: string; duration: number; start_time: string | null; time_is_computed: boolean; partition_id: string | null; version: number }
export interface MoveRefs { requirements: number; records: number; /** timing roles whose parent cue is in the group but whose child is not, or the reverse */ splitParentChild: number; stageClear: number }
export interface MoveEffect { count: number; minutes: number; fixedTimes: number; sentence: string; warnings: string[]; versions: Record<string, number> }
export const MAX_GROUP = 50;

export function moveEffect(sources: readonly MoveSource[], o: { fromLabel: string; toLabel: string; wholeSection: boolean; sectionLabel?: string | null; refs: MoveRefs }): MoveEffect {
  const minutes = sources.reduce((s, c) => s + (c.duration > 0 ? c.duration : 0), 0);
  const fixed = sources.filter((c) => !c.time_is_computed && c.start_time).length;
  const n = sources.length;
  const parts = [`${n} cue${n === 1 ? "" : "s"} will move from ${o.fromLabel} to the end of ${o.toLabel}, keeping their identities and order.`, `${o.fromLabel} gets ${minutes} min shorter and ${o.toLabel} gets ${minutes} min longer; cues after them in ${o.fromLabel} that follow on from them recalculate their start times.`];
  const warnings: string[] = [];
  if (fixed > 0) parts.push(`${fixed} ${fixed === 1 ? "has" : "have"} a fixed start time that moves with ${fixed === 1 ? "it" : "them"}, so check for overlap in ${o.toLabel}.`);
  if (o.wholeSection) parts.push(`The section${o.sectionLabel ? ` “${o.sectionLabel}”` : ""} moves with them.`);
  else if (sources.some((c) => c.partition_id)) warnings.push("Some of these cues belong to a section. Moving only some of them takes those cues out of that section; the section stays behind.");
  if (o.refs.requirements > 0) parts.push(`${o.refs.requirements} requirement${o.refs.requirements === 1 ? "" : "s"} attached to these cues stay attached.`);
  if (o.refs.records > 0) parts.push(`${o.refs.records} comment, task or note record${o.refs.records === 1 ? "" : "s"} about these cues stay attached.`);
  if (o.refs.splitParentChild > 0) warnings.push(`${o.refs.splitParentChild} timing role${o.refs.splitParentChild === 1 ? "" : "s"} link a moved cue to a cue that stays behind (part of / parent). The link is kept but now crosses shows: check it.`);
  if (o.refs.stageClear > 0) warnings.push(`${o.refs.stageClear} stage-clear dependenc${o.refs.stageClear === 1 ? "y" : "ies"} involve these cues. They are kept and may now span two shows.`);
  return { count: n, minutes, fixedTimes: fixed, sentence: parts.join(" "), warnings, versions: Object.fromEntries(sources.map((c) => [c.id, c.version])) };
}
export function deleteEffect(sources: readonly MoveSource[], o: { label: string; refs: MoveRefs }): MoveEffect {
  const n = sources.length;
  const minutes = sources.reduce((s, c) => s + (c.duration > 0 ? c.duration : 0), 0);
  const parts = [`${n} cue${n === 1 ? "" : "s"} will be deleted from ${o.label}, together or not at all, and kept in Deleted cues so they can be restored.`, `${o.label} gets ${minutes} min shorter.`];
  const warnings: string[] = [];
  if (o.refs.requirements > 0) warnings.push(`${o.refs.requirements} requirement${o.refs.requirements === 1 ? "" : "s"} attach to these cues. They are kept, and will show "cue removed".`);
  if (o.refs.records > 0 || o.refs.splitParentChild > 0 || o.refs.stageClear > 0) warnings.push("Records, timing roles or stage-clear steps that mention these cues are kept and will point at a deleted cue.");
  return { count: n, minutes, fixedTimes: 0, sentence: parts.join(" "), warnings, versions: Object.fromEntries(sources.map((c) => [c.id, c.version])) };
}
export function validateGroupRequest(b: { cueIds?: unknown; sourceSectionId?: unknown; versions?: unknown }): { ok: true; ids: string[] | null; sectionId: string | null; versions: Record<string, number> | null } | { ok: false; error: string } {
  const sectionId = typeof b.sourceSectionId === "string" && b.sourceSectionId ? b.sourceSectionId : null;
  let ids: string[] | null = null;
  if (!sectionId) {
    if (!Array.isArray(b.cueIds) || b.cueIds.length === 0 || b.cueIds.some((x) => typeof x !== "string")) return { ok: false, error: "Choose at least one cue." };
    ids = [...new Set(b.cueIds as string[])];
    if (ids.length > MAX_GROUP) return { ok: false, error: `Choose at most ${MAX_GROUP} cues at a time.` };
  }
  let versions: Record<string, number> | null = null;
  if (b.versions !== undefined) {
    if (!b.versions || typeof b.versions !== "object" || Array.isArray(b.versions) || Object.values(b.versions as object).some((v) => !Number.isInteger(v) || (v as number) < 0)) return { ok: false, error: "Send the versions you previewed." }; // version 0 is a real version: a cue nobody has edited is at 0 (programs.version defaults to 0)
    versions = b.versions as Record<string, number>;
  }
  return { ok: true, ids, sectionId, versions };
}
