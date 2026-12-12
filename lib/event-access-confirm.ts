// What counts as a confirmation that the signed-in context may see an event (review R3-F1). GET /api/events/[id] answers
// success as `{ ok: true, event: <the event row> }`. Anything else that arrives with a 2xx status (an empty object, an array,
// an error envelope, `ok` without an event, another event's row) proves nothing: the guard treats it as unknown, not as access
// and not as refusal.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** The ids name the same event. Event ids are uuids: the database answers in lower case whatever case the address used. */
function sameEvent(got: unknown, asked: string): boolean {
  if (typeof got !== "string" || got === "") return false;
  if (got === asked) return true;
  return UUID_RE.test(got) && UUID_RE.test(asked) && got.toLowerCase() === asked.toLowerCase();
}

export function confirmsEvent(body: unknown, eventId: string): boolean {
  if (!isRecord(body) || body.ok !== true) return false;
  if (body.error !== undefined && body.error !== null) return false; // contradictory
  return isRecord(body.event) && sameEvent(body.event.id, eventId);
}
