// Cue delete, as the cue sheet sends it. The page hides a row at once, waits out the Undo window, and only then sends DELETE. This module is the part that is
// independent of React: when the DELETE may be sent, how each answer is judged, and what the operator is told. Nothing here ever claims a state the server did not confirm.

/** How long the "Cue deleted · Undo" toast offers Undo. The same constant drives the toast, so the two cannot drift apart again (KF-04). */
export const UNDO_WINDOW_MS = 6000;
/** The DELETE is sent only after the Undo window has closed, with a margin for timer jitter. Undo therefore never races a request already on the wire. */
export const DELETE_SEND_DELAY_MS = UNDO_WINDOW_MS + 250;

export type DeleteVerdict = "deleted" | "refused" | "unknown";
export interface DeleteResult { id: string; verdict: DeleteVerdict; status: number | null }

/**
 * 2xx: deleted. 404: the cue is already gone, so the row stays hidden. Any other 4xx is a definite refusal (permission, conflict, bad request): nothing changed.
 * No answer at all (network) or a 5xx cannot say whether the server applied it, so it is "unknown", never "refused".
 */
export function judgeDelete(status: number | null): DeleteVerdict {
  if (status === null) return "unknown";
  if (status >= 200 && status < 300) return "deleted";
  if (status === 404) return "deleted";
  if (status >= 400 && status < 500) return "refused";
  return "unknown";
}

export async function sendDeletes(ids: string[], eventId: string, opts: { keepalive?: boolean; fetchImpl?: typeof fetch } = {}): Promise<DeleteResult[]> {
  const doFetch = opts.fetchImpl ?? fetch;
  return Promise.all(
    ids.map(async (id): Promise<DeleteResult> => {
      try {
        const res = await doFetch(`/api/programs/${encodeURIComponent(id)}?eventId=${encodeURIComponent(eventId)}`, { method: "DELETE", ...(opts.keepalive ? { keepalive: true } : {}) });
        return { id, verdict: judgeDelete(res.status), status: res.status };
      } catch {
        return { id, verdict: "unknown", status: null };
      }
    }),
  );
}

export interface DeleteNotice {
  /** Rows to put back in the list: the server definitely refused them. */
  restoreIds: string[];
  /** Re-read the list from the server: some outcome is unknown, so the screen must not guess. */
  reload: boolean;
  /** One announcement, or null when every delete was confirmed (the "Cue deleted" toast already said so). */
  message: string | null;
}

export function deleteNotice(results: DeleteResult[]): DeleteNotice {
  const refused = results.filter((r) => r.verdict === "refused");
  const unknown = results.filter((r) => r.verdict === "unknown");
  const many = results.length > 1;
  const parts: string[] = [];
  if (refused.length) {
    const denied = refused.every((r) => r.status === 401 || r.status === 403);
    const what = refused.length === 1 ? "That cue is" : `${refused.length} cues are`;
    parts.push(denied ? `You don't have permission to delete cues here. ${what} back in the list.` : `The server refused the delete (${[...new Set(refused.map((r) => r.status))].join(", ")}). ${what} back in the list.`);
  }
  if (unknown.length) {
    parts.push(`Couldn't confirm ${unknown.length === 1 && !many ? "the delete" : `${unknown.length} of the deletes`}. The list was reloaded, so it shows what is saved.`);
  }
  return { restoreIds: refused.map((r) => r.id), reload: unknown.length > 0, message: parts.length ? parts.join(" ") : null };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// Attempted dispatch is not confirmed deletion.
//
// When the page is closed, reloaded or navigated away inside the Undo window, the pending DELETE is handed to the browser (keepalive). The browser may or may not deliver it, and the
// page that sent it cannot see the answer. So the page records WHAT IT TRIED, and the next load of the same session compares that record with what the server really holds:
// a cue that is gone was deleted; a cue that is still there was not, and the operator is told. There is no automatic retry: a DELETE sent on someone's behalf later, without them
// looking, is exactly what the Undo window exists to prevent, and the server offers no replay contract (no request id) that would make a repeat provably harmless.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface DeleteAttempt { id: string; name: string; sessionId: string; at: number }
/** An unreconciled record older than this is dropped without a notice: it can no longer say anything useful about what the operator saw. */
export const ATTEMPT_TTL_MS = 60 * 60 * 1000;
const attemptsKey = (eventId: string) => `kramflow:cue-delete-attempts:${eventId}`;
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function readAttempts(storage: StorageLike, eventId: string): DeleteAttempt[] {
  try {
    const parsed = JSON.parse(storage.getItem(attemptsKey(eventId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((a): a is DeleteAttempt => a && typeof a.id === "string" && typeof a.sessionId === "string" && typeof a.at === "number") : [];
  } catch {
    return [];
  }
}
function writeAttempts(storage: StorageLike, eventId: string, list: DeleteAttempt[]) {
  try {
    if (list.length) storage.setItem(attemptsKey(eventId), JSON.stringify(list));
    else storage.removeItem(attemptsKey(eventId));
  } catch {
    /* storage unavailable or full: the reload still happens, only the later notice is lost */
  }
}

/** Remember cues whose DELETE was handed to the browser during unload. Merges with any record already there (repeated reloads), newest wins per id. */
export function recordDeleteAttempts(storage: StorageLike, eventId: string, attempts: DeleteAttempt[]) {
  const byId = new Map(readAttempts(storage, eventId).map((a) => [a.id, a]));
  for (const a of attempts) byId.set(a.id, a);
  writeAttempts(storage, eventId, [...byId.values()]);
}

export interface AttemptOutcome { confirmed: DeleteAttempt[]; stillThere: DeleteAttempt[] }

/**
 * Settle the record against the rows the server returned for `sessionId`. Only that session's records are settled (a record for another session stays until it is opened or expires).
 * A record is removed once settled, so each outcome is reported at most once.
 */
export function settleDeleteAttempts(storage: StorageLike, eventId: string, sessionId: string, presentIds: ReadonlySet<string>, now: number = Date.now()): AttemptOutcome {
  const all = readAttempts(storage, eventId).filter((a) => now - a.at <= ATTEMPT_TTL_MS);
  const mine = all.filter((a) => a.sessionId === sessionId);
  writeAttempts(storage, eventId, all.filter((a) => a.sessionId !== sessionId));
  return { confirmed: mine.filter((a) => !presentIds.has(a.id)), stillThere: mine.filter((a) => presentIds.has(a.id)) };
}

/** What to tell the operator after a reload. Null when every attempted delete is confirmed (the earlier "Cue deleted" was true). */
export function attemptNotice(outcome: AttemptOutcome): string | null {
  const n = outcome.stillThere.length;
  if (!n) return null;
  const names = outcome.stillThere.slice(0, 2).map((a) => `"${a.name}"`).join(", ") + (n > 2 ? ` and ${n - 2} more` : "");
  return n === 1
    ? `The delete of ${names} did not go through before the page reloaded, so it is still in the list. Delete it again if you still want it gone.`
    : `The deletes of ${names} did not go through before the page reloaded, so they are still in the list. Delete them again if you still want them gone.`;
}
