// Settings 02 (Defaults and ownership): the wire contracts of the three things the section reads and writes, checked STRICTLY on the client and shared with the routes so both sides mean
// the same thing. An absent field is never silently turned into an empty value; where "absent" is a real, documented state it is spelled out here.
//
//   account defaults   GET  { ok, enabled:false }                                  -> not installed on this database
//                           { ok, enabled:true, defaults:{timezone,timeFormat}, version }   -> both keys REQUIRED (null = no default); version integer >= 0.
//                                                                                    version 0 with both null is the documented "no row yet" shape (a new account).
//                      PUT  needs expected_version (the version that was read); answers { ok, defaults:{timezone,timeFormat}, version }, version = expected + 1.
//                           409 defaults_conflict carries the stored { defaults, version }.
//   event metadata     the event row's `metadata` key. Key absent = the column is not installed (documented "off"). null or {} = nothing set yet. Inside the object a key is present
//                      only when a value was set (the server stores only what was set), and every present key must have its right type.
//   ownership          { ok, readiness:boolean, groups:[...] } where every group says whether it could be read (`available`) and never maps "unavailable" to "empty".
import { isValidTimezone } from "@/lib/domain/model";
import { validateMetadata, type EventMetadata } from "@/lib/domain/event-settings";

export type ClockFormat = "12h" | "24h";
export interface AccountDefaultsWire { timezone: string | null; timeFormat: ClockFormat | null }
export interface AccountDefaultsDraft { timezone: string; timeFormat: "" | ClockFormat }
export type AccountRead = { kind: "off" } | { kind: "ready"; defaults: AccountDefaultsWire; version: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseAccountDefaultsValue(raw: unknown): AccountDefaultsWire | null {
  if (!isObj(raw)) return null;
  if (!("timezone" in raw) || !("timeFormat" in raw)) return null; // absent is not null
  const tz = raw.timezone, tf = raw.timeFormat;
  if (tz !== null && (typeof tz !== "string" || !isValidTimezone(tz))) return null;
  if (tf !== null && tf !== "12h" && tf !== "24h") return null;
  return { timezone: tz as string | null, timeFormat: tf as ClockFormat | null };
}
const isVersion = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export function parseAccountRead(json: unknown): AccountRead | null {
  if (!isObj(json) || json.ok !== true) return null;
  if (json.enabled === false) return { kind: "off" };
  if (json.enabled !== true) return null;
  const defaults = parseAccountDefaultsValue(json.defaults);
  if (!defaults || !isVersion(json.version)) return null;
  return { kind: "ready", defaults, version: json.version };
}
/** A save answer: ok, the stored values (complete) and the new version. Anything else is not an acknowledgement. */
export function parseAccountAck(json: unknown): { defaults: AccountDefaultsWire; version: number } | null {
  if (!isObj(json) || json.ok !== true) return null;
  const defaults = parseAccountDefaultsValue(json.defaults);
  if (!defaults || !isVersion(json.version) || json.version < 1) return null;
  return { defaults, version: json.version };
}
export const accountToDraft = (d: AccountDefaultsWire): AccountDefaultsDraft => ({ timezone: d.timezone ?? "", timeFormat: d.timeFormat ?? "" });
export const accountToWire = (d: AccountDefaultsDraft): AccountDefaultsWire => ({ timezone: d.timezone === "" ? null : d.timezone, timeFormat: d.timeFormat === "" ? null : d.timeFormat });
export function validateAccountDraft(d: AccountDefaultsDraft): { timezone?: string; timeFormat?: string } {
  const e: { timezone?: string; timeFormat?: string } = {};
  if (d.timezone !== "" && !isValidTimezone(d.timezone)) e.timezone = "That isn't a known time zone.";
  if (d.timeFormat !== "" && d.timeFormat !== "12h" && d.timeFormat !== "24h") e.timeFormat = "Choose 12-hour, 24-hour or no default.";
  return e;
}
export const sameAccount = (a: AccountDefaultsDraft, b: AccountDefaultsDraft) => a.timezone === b.timezone && a.timeFormat === b.timeFormat;

// ---- event metadata (optional details) ----
export interface MetaDraft { clientRef: string; labels: string; brandColor: string; locationDetail: string; notes: string }
export const META_KEYS: (keyof MetaDraft)[] = ["clientRef", "labels", "brandColor", "locationDetail", "notes"];
export type MetaRead = { kind: "off" } | { kind: "ready"; metadata: EventMetadata; raw: Record<string, unknown> | null };

/** A metadata VALUE (the object as stored, or null), checked: null = nothing set; present keys must have the right types; keys the server never stores are not this contract. */
export function parseMetadataObject(raw: unknown): { metadata: EventMetadata; raw: Record<string, unknown> | null } | null {
  if (raw === null) return { metadata: {}, raw: null };
  if (!isObj(raw)) return null;
  for (const k of ["clientRef", "brandColor", "locationDetail", "notes"] as const) if (k in raw && typeof raw[k] !== "string") return null;
  if ("labels" in raw && (!Array.isArray(raw.labels) || raw.labels.some((l) => typeof l !== "string"))) return null;
  for (const k of Object.keys(raw)) if (!META_KEYS.includes(k as keyof MetaDraft)) return null;
  return { metadata: raw as EventMetadata, raw };
}
/**
 * The metadata of an event row, checked. The row itself must be COMPLETE (this event, with its ordinary columns present), so a partial body is never read as "the column is not installed":
 * only a complete row WITHOUT the metadata key means not installed (the server selects every column it has).
 */
export function parseMetadataRead(event: unknown, eventId: string): MetaRead | null {
  if (!isObj(event) || event.id !== eventId) return null;
  if (typeof event.name !== "string" || event.name.trim() === "") return null;
  for (const k of ["event_date", "venue", "timezone"] as const) if (!(k in event)) return null;
  if (!("metadata" in event)) return { kind: "off" };
  const m = parseMetadataObject(event.metadata);
  return m ? { kind: "ready", ...m } : null;
}
export const metaToDraft = (m: EventMetadata): MetaDraft => ({ clientRef: m.clientRef ?? "", labels: (m.labels ?? []).join(", "), brandColor: m.brandColor ?? "", locationDetail: m.locationDetail ?? "", notes: m.notes ?? "" });
export const metaToPayload = (d: MetaDraft) => ({ clientRef: d.clientRef, labels: d.labels.split(",").map((x) => x.trim()).filter(Boolean), brandColor: d.brandColor, locationDetail: d.locationDetail, notes: d.notes });
/** What the server will store for a draft (the same pure validator the route uses), or the per-field problems. */
export function canonicalMetadata(d: MetaDraft): { ok: true; value: EventMetadata } | { ok: false; errors: Record<string, string> } {
  const r = validateMetadata(metaToPayload(d));
  return r.ok ? r : { ok: false, errors: r.errors };
}
export const sameMeta = (a: MetaDraft, b: MetaDraft) => META_KEYS.every((k) => a[k] === b[k]);
export const sameMetadataValue = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

export const METADATA_BASELINE_HEADER = "x-event-metadata-baseline";
/** The metadata exactly as it was read (an object, or null), carried in a header (ASCII-safe) so the server can compare it atomically. */
export function encodeMetadataBaseline(raw: Record<string, unknown> | null): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ m: raw }));
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeMetadataBaseline(header: string | null): { ok: true; raw: Record<string, unknown> | null } | { ok: false } {
  if (!header) return { ok: false };
  try {
    const b64 = header.replace(/-/g, "+").replace(/_/g, "/");
    const text = new TextDecoder().decode(Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0)));
    const o = JSON.parse(text) as { m?: unknown };
    if (!isObj(o) || !("m" in o)) return { ok: false };
    if (o.m !== null && !isObj(o.m)) return { ok: false };
    return { ok: true, raw: o.m as Record<string, unknown> | null };
  } catch {
    return { ok: false };
  }
}

/** After a conflict: keep the person's own EDITS (fields that differ from what they opened) on top of the stored values; every untouched field takes the stored value. */
export function mergeEdits<T extends Record<string, string>>(mine: T, openedFrom: T, current: T): T {
  const out = { ...current };
  for (const k of Object.keys(mine) as (keyof T)[]) if (mine[k] !== openedFrom[k]) out[k] = mine[k];
  return out;
}

// ---- ownership ----
export interface OwnershipView {
  group: string; label: string; local: number; sentence: string; available: boolean;
  external: { system: string; records: number; stale: number; neverRead: number; example: string | null }[];
}
/** Only an explicit http(s) URL may become a link. */
export function safeHttpUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.length > 2000) return null;
  try {
    const x = new URL(u);
    return x.protocol === "http:" || x.protocol === "https:" ? x.toString() : null;
  } catch {
    return null;
  }
}
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
export function parseOwnership(json: unknown): { readiness: boolean; groups: OwnershipView[] } | null {
  if (!isObj(json) || json.ok !== true || typeof json.readiness !== "boolean" || !Array.isArray(json.groups)) return null;
  const groups: OwnershipView[] = [];
  for (const g of json.groups) {
    if (!isObj(g) || typeof g.group !== "string" || typeof g.label !== "string" || typeof g.sentence !== "string" || typeof g.available !== "boolean" || !isCount(g.local) || !Array.isArray(g.external)) return null;
    const external: OwnershipView["external"] = [];
    for (const c of g.external) {
      if (!isObj(c) || typeof c.system !== "string" || !isCount(c.records) || !isCount(c.stale) || !isCount(c.neverRead)) return null;
      external.push({ system: c.system, records: c.records, stale: c.stale, neverRead: c.neverRead, example: safeHttpUrl(c.example) });
    }
    groups.push({ group: g.group, label: g.label, local: g.local, sentence: g.sentence, available: g.available, external });
  }
  return { readiness: json.readiness, groups };
}
