// KF-050: one honest vocabulary for "did my edit save?". Six states, each with fixed words, derived from facts the form
// already tracks. Precedence puts the worst-known state first: an unresolved outcome is never shown as saved or unsaved.
//
//   unknown   the server may or may not have it; do not save again blindly
//   conflict  someone else changed the same thing; nothing was saved
//   failed    the server refused; nothing was saved; the draft is still here
//   saving    a request is in flight
//   unsaved   edits exist that no request has carried
//   saved     the server confirmed the last request; says when

export type SaveState = "unknown" | "conflict" | "failed" | "saving" | "unsaved" | "saved";

export interface SaveFacts {
  saving: boolean;
  outcomeUnknown: boolean;
  conflict: boolean;
  failed: boolean;
  dirty: boolean;
  /** Epoch ms of the last answer in which the server confirmed a save, if any in this form. */
  savedAt: number | null;
}

export function saveStateOf(f: SaveFacts): SaveState {
  if (f.outcomeUnknown) return "unknown";
  if (f.saving) return "saving";
  if (f.conflict) return "conflict";
  if (f.failed) return "failed";
  if (f.dirty) return "unsaved";
  return "saved";
}

const clock = (ms: number, tz?: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(tz ? { timeZone: tz } : {}) }).format(ms);

export function saveStatusText(state: SaveState, savedAt: number | null, tz?: string): string {
  switch (state) {
    case "unknown": return "Not confirmed. This may or may not have saved.";
    case "conflict": return "Not saved. Someone else changed the same thing.";
    case "failed": return "Not saved. Your changes are still here.";
    case "saving": return "Saving…";
    case "unsaved": return "Unsaved changes";
    case "saved": return savedAt === null ? "No changes" : `Saved at ${clock(savedAt, tz)}`;
  }
}
