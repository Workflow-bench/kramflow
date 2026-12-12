// Inventory KF-118: two people edit the same cue. When the stored version moved on since one of them opened it, their save
// is not simply refused: each field is judged on its own, against what they LOADED (base), what they now WANT (yours) and
// what is STORED (theirs).
//   - they did not change it            -> leave whatever is stored (their work is kept)
//   - only they changed it              -> take theirs-as-edited ("yours")
//   - stored already equals yours       -> nothing to write
//   - both changed it, to different values -> a CONFLICT the person must resolve; nothing is written
// Pure and total: it never invents a value, and a field it cannot compare is a conflict, not a guess.

export interface FieldConflict {
  field: string;
  yours: unknown;
  theirs: unknown;
}

export type MergeResult =
  | { ok: true; apply: Record<string, unknown>; kept: string[] }
  | { ok: false; conflicts: FieldConflict[]; apply: Record<string, unknown> };

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** All three arguments are in the same shape (database columns). `intent` holds only the fields the save would write. */
export function mergeFields(base: Record<string, unknown>, intent: Record<string, unknown>, stored: Record<string, unknown>): MergeResult {
  const apply: Record<string, unknown> = {};
  const kept: string[] = [];
  const conflicts: FieldConflict[] = [];
  for (const field of Object.keys(intent)) {
    const yours = intent[field];
    if (same(yours, base[field])) continue; // not changed by this person: the stored value stands
    if (same(stored[field], yours)) continue; // stored already says it
    if (same(stored[field], base[field])) {
      apply[field] = yours; // nobody else touched it: this person's change goes in
      continue;
    }
    conflicts.push({ field, yours, theirs: stored[field] ?? null });
  }
  // Fields the other side changed and this person left alone are reported so the form can say "kept their change".
  for (const field of Object.keys(intent)) if (same(intent[field], base[field]) && !same(stored[field], base[field])) kept.push(field);
  return conflicts.length > 0 ? { ok: false, conflicts, apply } : { ok: true, apply, kept };
}
