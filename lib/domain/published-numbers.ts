// Published cue numbers (KF-063). A cue's position in the plan (sort_order) changes whenever it is moved; the number people were TOLD must not. A
// published number is explicit and frozen: assigned once, never renumbered by reordering, never reused after a cue is deleted or cut.
export interface NumberedCue { id: string; sort_order: number; published_number: string | null }
const numericPart = (s: string): number => {
  const m = /^\d+/.exec(s.trim());
  return m ? Number(m[0]) : 0;
};
export function validatePublished(input: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof input !== "string") return { ok: false, error: "A cue number is text, like 12 or 12A." };
  const v = input.trim();
  if (v.length < 1 || v.length > 20) return { ok: false, error: "A cue number is 1 to 20 characters." };
  if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, error: "A cue number can't contain control characters." };
  return { ok: true, value: v };
}
/**
 * Numbers for every cue that has none yet, in plan order. They continue AFTER the highest number ever used (including retired numbers of deleted or cut
 * cues), so a number is never handed out twice. Cues that already have one are untouched.
 */
export function planPublishing(cues: readonly NumberedCue[], retired: readonly string[] = []): { id: string; number: string }[] {
  let next = Math.max(0, ...cues.map((c) => (c.published_number ? numericPart(c.published_number) : 0)), ...retired.map(numericPart)) + 1;
  return [...cues].filter((c) => !c.published_number).sort((a, b) => a.sort_order - b.sort_order).map((c) => ({ id: c.id, number: String(next++) }));
}
/** Duplicates among already-published numbers (should be empty); used to refuse a manual number that is taken. */
export function isTaken(cues: readonly NumberedCue[], number: string, exceptId?: string): boolean {
  return cues.some((c) => c.id !== exceptId && c.published_number?.trim().toLowerCase() === number.trim().toLowerCase());
}
