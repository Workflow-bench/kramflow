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
