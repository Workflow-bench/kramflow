// Copying cues (KF-060, 061): what a copy does to the target, said BEFORE it is made. Copies always get new ids, are appended at the end of the target
// (never inserted over or beside anything), and start as drafts. The wording below is the timing effect the person confirms.
export interface CopySource { id: string; name: string; duration: number; start_time: string | null; time_is_computed: boolean; type?: string }
export interface CopyEffect { count: number; addedMinutes: number; fixedTimes: number; sentence: string }
export const MAX_COPY = 50;

export function copyEffect(sources: readonly CopySource[], targetLabel: string): CopyEffect {
  const addedMinutes = sources.reduce((s, c) => s + (c.duration > 0 ? c.duration : 0), 0);
  const fixedTimes = sources.filter((c) => !c.time_is_computed && c.start_time).length;
  const n = sources.length;
  const parts = [`${n} cue${n === 1 ? "" : "s"} will be copied to the end of ${targetLabel} as new draft cues (new identities; the originals are untouched).`, `That adds ${addedMinutes} min to its running total.`];
  if (fixedTimes > 0) parts.push(`${fixedTimes} ${fixedTimes === 1 ? "has" : "have"} a fixed start time carried over, so check for overlap with what is already there.`);
  return { count: n, addedMinutes, fixedTimes, sentence: parts.join(" ") };
}
export function validateCopyRequest(b: { sourceIds?: unknown; targetSessionId?: unknown }): { ok: true; ids: string[]; target: string } | { ok: false; error: string } {
  if (!Array.isArray(b.sourceIds) || b.sourceIds.length === 0 || b.sourceIds.some((x) => typeof x !== "string")) return { ok: false, error: "Choose at least one cue to copy." };
  const ids = [...new Set(b.sourceIds as string[])];
  if (ids.length > MAX_COPY) return { ok: false, error: `Copy at most ${MAX_COPY} cues at a time.` };
  if (typeof b.targetSessionId !== "string" || !b.targetSessionId) return { ok: false, error: "Choose which show to copy into." };
  return { ok: true, ids, target: b.targetSessionId };
}
