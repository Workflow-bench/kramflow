// What a broadcast send answer means (Remote R04). The broadcast route inserts a NEW row on every request and has no attempt-replay contract, so this module never makes a send look
// safe to repeat: it only says what the answer proves. A saved broadcast is SERVER ACCEPTANCE, not proof that any display showed it. Pure apart from the body read and the timer.
export type BroadcastOutcome =
  | { kind: "accepted"; id: string }
  | { kind: "refused"; status: number; message: string }
  | { kind: "unknown"; why: string };

/** The whole answer must prove a saved broadcast: `{ ok: true, broadcast: { id } }` on a 2xx. Anything else that arrived with a 2xx is not understood, so it is UNKNOWN, never a success. */
export function validateAccepted(json: unknown): { id: string } | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const j = json as { ok?: unknown; broadcast?: unknown };
  if (j.ok !== true || !j.broadcast || typeof j.broadcast !== "object" || Array.isArray(j.broadcast)) return null;
  const id = (j.broadcast as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? { id } : null;
}

/**
 * `null` (the wrapper's "no answer"), 5xx, a body that never ends or is not the success envelope = unknown (it may have been saved). A 4xx is the server saying no: refused, nothing saved.
 * The body read is bounded by `ms`; the caller bounds the headers.
 */
export async function readBroadcastOutcome(res: Response | null, ms = 10_000): Promise<BroadcastOutcome> {
  if (!res) return { kind: "unknown", why: "No answer came back." };
  if (res.status >= 500) return { kind: "unknown", why: `The server answered ${res.status}.` };
  if (!res.ok) return { kind: "refused", status: res.status, message: res.status === 401 || res.status === 403 ? "You no longer have permission to send this." : `The server did not accept it (${res.status}).` };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = await Promise.race([
      res.json().then((j) => ({ j }), () => ({ j: null as unknown })),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
    if (body === null) return { kind: "unknown", why: "The answer never finished arriving." };
    const ok = validateAccepted(body.j);
    return ok ? { kind: "accepted", id: ok.id } : { kind: "unknown", why: "The answer was not in a form that proves it was saved." };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
