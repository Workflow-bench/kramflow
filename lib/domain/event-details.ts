// Event Details (Settings 01): one contract for the five event fields that name and time-anchor an event, shared by the server route and the
// Settings form so both sides apply the SAME rules and neither silently rewrites what a person typed.
//
//   name         required, trimmed, at most 120 characters. Never truncated: too long is refused.
//   event_date   optional START date (YYYY-MM-DD, a real calendar day) or null. Not a schedule: it does not place any session.
//   venue        optional, trimmed, at most 200 characters; empty means not set (null).
//   timezone     optional IANA zone or null/"" (unset: the event then uses its owner's account default, if any).
//   time_format  "12h" | "24h".
//
// Length is counted in characters (code points), the same way on both sides, so an emoji is one character and nothing is ever cut in half.
import { isValidTimezone } from "@/lib/domain/model";

export const EVENT_NAME_MAX = 120;
export const EVENT_VENUE_MAX = 200;
export type DetailsTimeFormat = "12h" | "24h";

/** The values exactly as the server stores and returns them. null = not set. `time_format` is undefined when the database does not have that column yet. */
export interface DetailsWire {
  name: string;
  event_date: string | null;
  venue: string | null;
  timezone: string | null;
  time_format?: DetailsTimeFormat;
}

/** What the form edits: text controls, so "not set" is "". */
export interface DetailsDraft {
  name: string;
  eventDate: string;
  venue: string;
  timezone: string;
  timeFormat: DetailsTimeFormat;
}

export type DetailsField = "name" | "event_date" | "venue" | "timezone" | "time_format";
export type DetailsErrors = Partial<Record<DetailsField, string>>;

export const charCount = (s: string) => [...s].length;

/** A real calendar day, e.g. 2028-02-29 (leap) yes, 2027-02-29 no. */
export function isCalendarDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const NAME_REQUIRED = "Give the event a name.";
export const NAME_TOO_LONG = `Keep the name to ${EVENT_NAME_MAX} characters or fewer.`;
export const VENUE_TOO_LONG = `Keep the venue to ${EVENT_VENUE_MAX} characters or fewer.`;
export const DATE_INVALID = "Use a real date, like 2026-11-01.";
export const ZONE_INVALID = "That isn't a known time zone.";
export const FORMAT_INVALID = "Choose 12-hour or 24-hour times.";

/** What a person has typed, checked the way the server will check it. Empty = fine. */
export function validateDraft(d: DetailsDraft): DetailsErrors {
  const e: DetailsErrors = {};
  const name = d.name.trim();
  if (name === "") e.name = NAME_REQUIRED;
  else if (charCount(name) > EVENT_NAME_MAX) e.name = NAME_TOO_LONG;
  if (charCount(d.venue.trim()) > EVENT_VENUE_MAX) e.venue = VENUE_TOO_LONG;
  if (d.eventDate !== "" && !isCalendarDate(d.eventDate)) e.event_date = DATE_INVALID;
  if (d.timezone !== "" && !isValidTimezone(d.timezone)) e.timezone = ZONE_INVALID;
  if (d.timeFormat !== "12h" && d.timeFormat !== "24h") e.time_format = FORMAT_INVALID;
  return e;
}

/** Wire values -> form text. */
export function toDraft(w: DetailsWire): DetailsDraft {
  return { name: w.name, eventDate: w.event_date ?? "", venue: w.venue ?? "", timezone: w.timezone ?? "", timeFormat: w.time_format ?? "12h" };
}

/** Form text -> the values the server would store for it (trimmed, empty = null). */
export function canonicalOf(d: DetailsDraft): Required<Omit<DetailsWire, "time_format">> & { time_format: DetailsTimeFormat } {
  return { name: d.name.trim(), event_date: d.eventDate === "" ? null : d.eventDate, venue: d.venue.trim() === "" ? null : d.venue.trim(), timezone: d.timezone === "" ? null : d.timezone, time_format: d.timeFormat };
}

const DRAFT_KEYS: (keyof DetailsDraft)[] = ["name", "eventDate", "venue", "timezone", "timeFormat"];
/** After a conflict: the person's own EDITS (fields they changed from the values they opened) are kept on top of the stored values; every field they did not touch takes the stored value, so a stale form can never put an old value back. */
export function mergeKeepingMyEdits(mine: DetailsDraft, openedFrom: DetailsWire, current: DetailsWire): DetailsDraft {
  const was = toDraft(openedFrom);
  const now = toDraft(current);
  const out: DetailsDraft = { ...now };
  for (const k of DRAFT_KEYS) if (mine[k] !== was[k]) (out as unknown as Record<string, string>)[k] = mine[k];
  return out;
}

export function sameDraft(a: DetailsDraft, b: DetailsDraft): boolean {
  return a.name === b.name && a.eventDate === b.eventDate && a.venue === b.venue && a.timezone === b.timezone && a.timeFormat === b.timeFormat;
}

/**
 * A row from GET/PATCH, checked STRICTLY: an absent field is not an explicit null. The ordinary columns (name, event_date, venue, timezone) must be present with the right types, so a partial
 * body is never turned into an editable blank baseline or into a "saved" acknowledgement. Complete rows whose optional columns are null are valid. The one deliberate exception is
 * `time_format`, which a database without the prepared migration does not have: absent (or null) stays unknown, and nothing is invented for it.
 */
export function parseDetailsRow(raw: unknown, eventId: string): DetailsWire | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.id !== eventId) return null;
  if (typeof r.name !== "string" || r.name.trim() === "") return null;
  for (const k of ["event_date", "venue", "timezone"] as const) if (!(k in r)) return null;
  const date = r.event_date;
  if (date !== null && !isCalendarDate(date)) return null;
  if (r.venue !== null && typeof r.venue !== "string") return null;
  if (r.timezone !== null && typeof r.timezone !== "string") return null;
  if (r.time_format !== undefined && r.time_format !== null && r.time_format !== "12h" && r.time_format !== "24h") return null;
  const out: DetailsWire = { name: r.name, event_date: date as string | null, venue: r.venue as string | null, timezone: r.timezone as string | null };
  if (r.time_format === "12h" || r.time_format === "24h") out.time_format = r.time_format;
  return out;
}

/** Same row without the event id, for a conflict answer's `current` object. */
export function parseCurrent(raw: unknown, eventId: string): DetailsWire | null {
  if (!raw || typeof raw !== "object") return null;
  return parseDetailsRow({ ...(raw as Record<string, unknown>), id: eventId }, eventId);
}

// ---- Baseline: the values a change was made from, carried in a header (ASCII-safe), compared atomically by the server ----
export const BASELINE_HEADER = "x-event-details-baseline";

export function encodeBaseline(b: DetailsWire): string {
  const json = JSON.stringify({ name: b.name, event_date: b.event_date, venue: b.venue, timezone: b.timezone, ...(b.time_format ? { time_format: b.time_format } : {}) });
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeBaseline(header: string | null): DetailsWire | null {
  if (!header) return null;
  try {
    const b64 = header.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const o = JSON.parse(text) as Record<string, unknown>;
    return parseDetailsRow({ id: "x", ...o }, "x");
  } catch {
    return null;
  }
}

// ---- Server side: what a PATCH body may carry for these fields ----
export interface DetailsPatchOk { ok: true; patch: Record<string, unknown> }
export interface DetailsPatchBad { ok: false; errors: DetailsErrors }

/** Validate the detail fields of a PATCH body. A key that is present must be valid: nothing is silently dropped, cleared or cut. Absent = unchanged. */
export function parseDetailsPatch(body: Record<string, unknown>): DetailsPatchOk | DetailsPatchBad {
  const patch: Record<string, unknown> = {};
  const errors: DetailsErrors = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim() === "") errors.name = NAME_REQUIRED;
    else if (charCount(body.name.trim()) > EVENT_NAME_MAX) errors.name = NAME_TOO_LONG;
    else patch.name = body.name.trim();
  }
  if (body.event_date !== undefined) {
    if (body.event_date === null) patch.event_date = null;
    else if (isCalendarDate(body.event_date)) patch.event_date = body.event_date;
    else errors.event_date = DATE_INVALID;
  }
  if (body.venue !== undefined) {
    if (body.venue === null) patch.venue = null;
    else if (typeof body.venue !== "string") errors.venue = "The venue must be text.";
    else if (charCount(body.venue.trim()) > EVENT_VENUE_MAX) errors.venue = VENUE_TOO_LONG;
    else patch.venue = body.venue.trim() === "" ? null : body.venue.trim();
  }
  if (body.timezone !== undefined) {
    if (body.timezone === null || body.timezone === "") patch.timezone = null;
    else if (isValidTimezone(body.timezone)) patch.timezone = body.timezone;
    else errors.timezone = ZONE_INVALID;
  }
  if (body.time_format !== undefined) {
    if (body.time_format === "12h" || body.time_format === "24h") patch.time_format = body.time_format;
    else errors.time_format = FORMAT_INVALID;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, patch };
}

export const DETAIL_KEYS = ["name", "event_date", "venue", "timezone", "time_format"] as const;
export const hasDetailKeys = (body: Record<string, unknown>) => DETAIL_KEYS.some((k) => body[k] !== undefined);

/** Do two sets of stored values agree on every field both carry? (time_format only when both know it.) */
export function sameWire(a: DetailsWire, b: DetailsWire): boolean {
  return a.name === b.name && a.event_date === b.event_date && a.venue === b.venue && a.timezone === b.timezone && (a.time_format === undefined || b.time_format === undefined || a.time_format === b.time_format);
}

// ---- Time zone choices ----
const FALLBACK_ZONES = ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Toronto", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin", "Africa/Johannesburg", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"];

/** Every zone a person may choose: the runtime's list (or a fixed one that includes America/Phoenix), always UTC, and a stored value the list lacks (an alias such as US/Pacific, or a zone this runtime does not list), so what is stored is always visible. */
export function timezoneChoices(stored: string, listOverride?: string[] | null): { value: string; label: string }[] {
  let zones: string[] = [];
  try {
    zones = listOverride !== undefined ? (listOverride ?? []) : ((Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []);
  } catch {
    zones = [];
  }
  const set = new Set(zones.length ? zones : FALLBACK_ZONES);
  set.add("UTC");
  set.add("America/Phoenix");
  if (stored && isValidTimezone(stored)) set.add(stored);
  const list = [...set].sort((a, b) => (a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b)));
  return list.map((z) => ({ value: z, label: z.replace(/_/g, " ") }));
}
