// Auditoriums (Settings 03): one contract for a room's name and for what a read or a write must look like, shared by the routes and the Settings screen so both sides mean the same thing.
//
//   name     trimmed, non-empty plain text, at most 120 characters counted as Unicode code points (an emoji is one). Never truncated: too long is refused. Control characters are refused.
//            EXISTING longer names are not touched: the limit applies to what is typed now, and a stored longer name still reads and renders.
//   row      { id, event_id, name, version? } with id and event_id UUID-shaped and event_id equal to the event asked about. `version` is the Rename baseline; a database without the prepared
//            migration has none, and then renaming is reported as not enabled (never guessed).
export const AUDITORIUM_NAME_MAX = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
/** A stored room's id as a CLIENT may rely on it: a non-empty token (the database issues UUIDs; the shape is enforced server-side where ids come in). */
export const isRoomId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v);
export const codePoints = (s: string) => [...s].length;

export const NAME_REQUIRED = "Give the room a name.";
export const NAME_TOO_LONG = `Keep the name to ${AUDITORIUM_NAME_MAX} characters or fewer.`;
export const NAME_BAD_CHARS = "Use plain text for the name.";

/** What was typed, checked the way the server checks it. Returns the problem, or null when fine. */
export function nameProblem(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return NAME_REQUIRED;
  if (codePoints(t) > AUDITORIUM_NAME_MAX) return NAME_TOO_LONG;
  if (/[\u0000-\u001f\u007f]/.test(t)) return NAME_BAD_CHARS;
  return null;
}
/** The value that will be stored for it. */
export const canonicalName = (raw: string) => raw.trim();
/** The key two names are "the same room" by for the duplicate WARNING: case, accents-as-typed and runs of spaces ignored. */
export const nameKey = (raw: string) => raw.trim().replace(/\s+/g, " ").toLowerCase();

// `uses` is how many cues point at the room (null = the server did not say, never "0"); `deletedAt` is set only on a deleted room (null on an active one, and on a database without the delete lifecycle).
export interface AuditoriumRow { id: string; event_id: string; name: string; version: number | null; uses: number | null; deletedAt: string | null }

/** One row, checked. A row of another event, a missing id or a name that is not text is not a row. */
export function parseAuditoriumRow(raw: unknown, eventId: string): AuditoriumRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isRoomId(r.id) || r.event_id !== eventId || typeof r.name !== "string" || r.name.trim() === "") return null;
  const v = r.version;
  if (v !== undefined && v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 1)) return null;
  const u = r.uses;
  if (u !== undefined && u !== null && (typeof u !== "number" || !Number.isInteger(u) || u < 0)) return null;
  const d = r.deleted_at;
  if (d !== undefined && d !== null && (typeof d !== "string" || Number.isNaN(Date.parse(d)))) return null;
  return { id: r.id, event_id: r.event_id as string, name: r.name, version: typeof v === "number" ? v : null, uses: typeof u === "number" ? u : null, deletedAt: typeof d === "string" ? d : null };
}
/** A list read: ok, an array of ACTIVE rooms, every row of THIS event. `lifecycle` says the database can delete and restore rooms; only then is `deleted` (the recoverable ones) listed. One bad row makes the
 *  whole answer unusable (nothing partial is shown as if it were complete). An active row that claims to be deleted, a deleted row that is not, or a room in both lists is a bad answer. */
export interface AuditoriumLists { rooms: AuditoriumRow[]; deleted: AuditoriumRow[]; lifecycle: boolean }
export function parseAuditoriumLists(json: unknown, eventId: string): AuditoriumLists | null {
  if (!json || typeof json !== "object") return null;
  const o = json as { ok?: unknown; auditoriums?: unknown; deleted?: unknown; lifecycle?: unknown };
  if (o.ok !== true || !Array.isArray(o.auditoriums)) return null;
  const lifecycle = o.lifecycle === true;
  const seen = new Set<string>();
  const take = (xs: unknown[], wantDeleted: boolean): AuditoriumRow[] | null => {
    const rows: AuditoriumRow[] = [];
    for (const x of xs) {
      const r = parseAuditoriumRow(x, eventId);
      if (!r || seen.has(r.id) || (r.deletedAt !== null) !== wantDeleted) return null;
      seen.add(r.id);
      rows.push(r);
    }
    return rows;
  };
  const rooms = take(o.auditoriums, false);
  if (!rooms) return null;
  if (o.deleted === undefined || o.deleted === null) return { rooms, deleted: [], lifecycle };
  if (!lifecycle || !Array.isArray(o.deleted)) return null;
  const deleted = take(o.deleted, true);
  return deleted ? { rooms, deleted, lifecycle } : null;
}
export function parseAuditoriumList(json: unknown, eventId: string): AuditoriumRow[] | null {
  return parseAuditoriumLists(json, eventId)?.rooms ?? null;
}
/** The cues that still use a room (the affected-cue preview of a blocked delete). */
export interface RoomCue { id: string; name: string; sessionId: string | null; showLabel: string | null }
export interface RoomUsage { uses: number; cues: RoomCue[] }
export function parseRoomUsage(json: unknown): RoomUsage | null {
  if (!json || typeof json !== "object") return null;
  const o = json as { ok?: unknown; uses?: unknown; cues?: unknown };
  if (o.ok !== true || typeof o.uses !== "number" || !Number.isInteger(o.uses) || o.uses < 0 || !Array.isArray(o.cues)) return null;
  const cues: RoomCue[] = [];
  for (const c of o.cues) {
    if (!c || typeof c !== "object") return null;
    const x = c as Record<string, unknown>;
    if (typeof x.id !== "string" || typeof x.name !== "string") return null;
    cues.push({ id: x.id, name: x.name, sessionId: typeof x.session_id === "string" ? x.session_id : null, showLabel: typeof x.show_label === "string" ? x.show_label : null });
  }
  return { uses: o.uses, cues };
}
/** A write answer: ok and the stored room of THIS event with a real id. */
export function parseAuditoriumAck(json: unknown, eventId: string): AuditoriumRow | null {
  if (!json || typeof json !== "object") return null;
  const o = json as { ok?: unknown; auditorium?: unknown };
  return o.ok === true ? parseAuditoriumRow(o.auditorium, eventId) : null;
}
/** A Delete or Restore answer, held to a stricter standard than a list, create or rename answer: the state it claims must be STATED. `deleted_at` has to be present on the room (a database row always carries it);
 *  Restore needs it to be explicitly null, Delete needs a real timestamp. Absent, undefined, wrong-typed or contradictory state is not an acknowledgement (the caller treats it as an unknown outcome). Other readers keep the
 *  lenient parser, because a database without the delete lifecycle has no such column. */
export function parseLifecycleAck(json: unknown, eventId: string, want: "deleted" | "restored"): AuditoriumRow | null {
  if (!json || typeof json !== "object") return null;
  const o = json as { ok?: unknown; auditorium?: unknown };
  if (o.ok !== true || !o.auditorium || typeof o.auditorium !== "object") return null;
  const raw = o.auditorium as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(raw, "deleted_at")) return null;
  const d = raw.deleted_at;
  if (want === "restored" ? d !== null : typeof d !== "string" || Number.isNaN(Date.parse(d))) return null;
  const row = parseAuditoriumRow(raw, eventId);
  if (!row || row.version === null) return null;
  return (row.deletedAt === null) === (want === "restored") ? row : null;
}
export const sameRoom = (a: AuditoriumRow, b: AuditoriumRow) => a.id === b.id && a.event_id === b.event_id && a.name === b.name && a.version === b.version && a.deletedAt === b.deletedAt;
