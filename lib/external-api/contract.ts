// Settings 07: the page's contract with the External API management routes. Pure and client-safe. Every record is validated before anything is drawn; an answer that does not fit is "not understood", never "no credentials".
// A secret never appears here except as the one-time `token` string handed straight to the in-memory reveal.

export interface CredView {
  id: string; eventId: string; label: string; scopes: string[]; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null; version: number; rotatedFrom: string | null; replacedBy: string | null; attemptId: string | null;
  /** The immutable canonical request identity stored with the row by the database (null on a row made before it existed). */
  intent: unknown;
}
export type CredStatus = "active" | "expired" | "revoked" | "legacy_control";
export const EXPIRY_OPTIONS: { days: number | null; label: string }[] = [
  { days: 30, label: "30 days" }, { days: 90, label: "90 days (suggested)" }, { days: 180, label: "180 days" }, { days: 365, label: "1 year" }, { days: null, label: "No expiry" },
];
export const LABEL_MAX = 80;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^kf_live_[A-Za-z0-9_-]{20,200}$/;
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const optTime = (v: unknown): string | null | undefined => (v === null ? null : isTime(v) ? v : undefined);
const KNOWN = new Set(["state:read", "live:control"]);

export function parseCredential(v: unknown, eventId?: string): CredView | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== "string" || !UUID.test(r.id)) return null;
  if (eventId !== undefined && r.event_id !== eventId) return null;
  if (typeof r.label !== "string" || !r.label.trim() || r.label.length > 120) return null;
  if (!Array.isArray(r.scopes) || r.scopes.length === 0 || r.scopes.length > 4 || !r.scopes.every((s) => typeof s === "string" && KNOWN.has(s))) return null;
  if (!isTime(r.created_at)) return null;
  const last = optTime(r.last_used_at), exp = optTime(r.expires_at), rev = optTime(r.revoked_at);
  if (last === undefined || exp === undefined || rev === undefined) return null;
  if (!(typeof r.version === "number" && Number.isInteger(r.version) && r.version >= 1)) return null;
  const idOrNull = (x: unknown) => (x === null || x === undefined ? null : typeof x === "string" && UUID.test(x) ? x : undefined);
  const rf = idOrNull(r.rotated_from), rb = idOrNull(r.replaced_by), at = idOrNull(r.attempt_id);
  if (rf === undefined || rb === undefined || at === undefined) return null;
  return { id: r.id, eventId: typeof r.event_id === "string" ? r.event_id : "", label: r.label, scopes: r.scopes as string[], createdAt: r.created_at, lastUsedAt: last, expiresAt: exp, revokedAt: rev, version: r.version, rotatedFrom: rf, replacedBy: rb, attemptId: at, intent: r.intent === undefined ? null : r.intent };
}

export type CredentialsRead = { kind: "ready"; credentials: CredView[]; serverNow: string } | { kind: "storage_missing" };
export function parseCredentialsRead(json: unknown, eventId: string): CredentialsRead | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  if (j.ok === false && j.code === "storage_missing") return { kind: "storage_missing" };
  if (j.ok !== true || !Array.isArray(j.credentials) || j.credentials.length > 500 || !isTime(j.serverNow)) return null;
  const seen = new Set<string>(); const out: CredView[] = [];
  for (const raw of j.credentials) { const c = parseCredential(raw, eventId); if (!c || seen.has(c.id)) return null; seen.add(c.id); out.push(c); }
  return { kind: "ready", credentials: out, serverNow: j.serverNow };
}

/** Status is judged against the SERVER time that came with the list, never the browser clock. */
export function statusOf(c: CredView, serverNowMs: number): CredStatus {
  if (c.revokedAt) return "revoked";
  if (c.expiresAt && Date.parse(c.expiresAt) <= serverNowMs) return "expired";
  if (c.scopes.includes("live:control")) return "legacy_control";
  return "active";
}
export const STATUS_WORD: Record<CredStatus, string> = { active: "Active", expired: "Expired", revoked: "Revoked", legacy_control: "Older control credential" };
export const abilityText = (scopes: string[]): string[] => scopes.map((s) => (s === "state:read" ? "Read the show's state" : "Live control (not available — this credential cannot control the show)"));
export const shortId = (id: string): string => id.slice(0, 8);

export interface Ack<T = object> { ok: boolean; data?: T }
type Wrapped = { ok?: unknown; credential?: unknown; previous?: unknown; token?: unknown; replay?: unknown; alreadyRevoked?: unknown };
const j = (x: unknown): Wrapped | null => (x && typeof x === "object" ? (x as Wrapped) : null);
const readOnly = (c: CredView) => c.scopes.length === 1 && c.scopes[0] === "state:read";
const DAY_MS = 86_400_000;
/** Key-order independent deep equality (Postgres jsonb stores keys in its own order, so a request identity read back is not in the order it was built). */
const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v));
const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);
/** The chosen lifetime, judged ONLY on the two timestamps the database wrote from one clock: expires_at minus created_at must be exactly N days (explicit no-expiry = null). No browser clock and no tolerance. */
export function lifetimeIs(c: Pick<CredView, "createdAt" | "expiresAt">, days: number | null): boolean {
  if (days === null) return c.expiresAt === null;
  return c.expiresAt !== null && Date.parse(c.expiresAt) - Date.parse(c.createdAt) === days * DAY_MS;
}
/** Optional binding of an acknowledgement to the event and request it proves. When the caller supplies them (the page always does), a response without matching proof is NOT success. */
export interface Binding { eventId?: string; attemptId?: string }
const bound = (c: CredView, b: Binding, intent: unknown): boolean => (b.eventId === undefined || c.eventId === b.eventId) && (b.attemptId === undefined || (c.attemptId === b.attemptId && same(c.intent, intent)));

export type CreateAck = { ok: true; credential: CredView; token: string | null } | { ok: false };
/** Create is confirmed only by a stored, read-only credential whose lifetime is exactly the one asked for, bound to this event and attempt and its frozen intent. A fresh answer must carry the one-time token (label and version 1); a replay never does. */
export function ackCreate(json: unknown, sent: { label: string; days: number | null } & Binding): CreateAck {
  const b = j(json); if (!b || b.ok !== true) return { ok: false };
  const c = parseCredential(b.credential); if (!c) return { ok: false };
  if (!readOnly(c) || c.rotatedFrom || !lifetimeIs(c, sent.days)) return { ok: false };
  if (!bound(c, sent, { kind: "create", label: sent.label, expiresInDays: sent.days })) return { ok: false };
  if (b.replay === true) return { ok: true, credential: c, token: null };
  if (c.label !== sent.label || c.version !== 1 || c.revokedAt) return { ok: false };
  return typeof b.token === "string" && TOKEN.test(b.token) ? { ok: true, credential: c, token: b.token } : { ok: false };
}
export type RotateAck = { ok: true; credential: CredView; previous: CredView; token: string | null } | { ok: false };
const sameInstant = (a: string | null, c: string | null) => (a === null || c === null ? a === c : Date.parse(a) === Date.parse(c));
/** Rotation: the original (revoked at version+1) is replaced by a DIFFERENT read-only credential that names it, keeps its expiry exactly (explicit null included), and is bound to this event, attempt and frozen intent. */
export function ackRotate(json: unknown, sent: { id: string; version: number; label: string } & Binding): RotateAck {
  const b = j(json); if (!b || b.ok !== true) return { ok: false };
  const c = parseCredential(b.credential), p = parseCredential(b.previous); if (!c || !p) return { ok: false };
  if (p.id !== sent.id || c.id === sent.id || !readOnly(c) || c.rotatedFrom !== sent.id) return { ok: false };
  if (!p.revokedAt || p.replacedBy !== c.id || p.version !== sent.version + 1) return { ok: false };
  if (!sameInstant(c.expiresAt, p.expiresAt)) return { ok: false };
  if (sent.eventId !== undefined && (c.eventId !== sent.eventId || p.eventId !== sent.eventId)) return { ok: false };
  if (sent.attemptId !== undefined && !(c.attemptId === sent.attemptId && same(c.intent, { kind: "rotate", from: sent.id, version: sent.version }))) return { ok: false };
  if (b.replay === true) return { ok: true, credential: c, previous: p, token: null };
  if (c.revokedAt || c.label !== sent.label) return { ok: false };
  return typeof b.token === "string" && TOKEN.test(b.token) ? { ok: true, credential: c, previous: p, token: b.token } : { ok: false };
}
export type RevokeAck = { ok: true; credential: CredView; already: boolean } | { ok: false };
export function ackRevoke(json: unknown, sent: { id: string; version: number } & Binding): RevokeAck {
  const b = j(json); if (!b || b.ok !== true) return { ok: false };
  const c = parseCredential(b.credential); if (!c || c.id !== sent.id || !c.revokedAt) return { ok: false };
  if (sent.eventId !== undefined && c.eventId !== sent.eventId) return { ok: false };
  if (b.alreadyRevoked === true) return { ok: true, credential: c, already: true };
  return c.version === sent.version + 1 ? { ok: true, credential: c, already: false } : { ok: false };
}
export type RenameAck = { ok: true; credential: CredView } | { ok: false };
export function ackRename(json: unknown, sent: { id: string; version: number; label: string } & Binding): RenameAck {
  const b = j(json); if (!b || b.ok !== true) return { ok: false };
  const c = parseCredential(b.credential); if (!c || c.id !== sent.id || c.label !== sent.label || c.revokedAt || c.version !== sent.version + 1) return { ok: false };
  if (sent.eventId !== undefined && c.eventId !== sent.eventId) return { ok: false };
  return { ok: true, credential: c };
}

export function validateLabel(raw: string): string | null {
  const t = raw.trim();
  if (!t) return "Give it a name, such as the device or service that will use it.";
  if ([...t].length > LABEL_MAX) return `Use at most ${LABEL_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(t)) return "Remove line breaks and control characters.";
  return null;
}

export function formatWhen(iso: string | null, timeZone: string | undefined): string {
  if (!iso) return "never";
  const ms = Date.parse(iso);
  try { return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(ms); } catch { return new Date(ms).toISOString(); }
}

/** What a read-only test of the event's own endpoint actually observed. Only fields the contract allows are kept. */
export interface TestObservation { phase: "ok" | "denied" | "limited" | "unavailable" | "bad"; status: number | null; observedAt: string | null; stateVersion: number | null; liveStatus: string | null; checkedAtMs: number; message: string }
export function parseStateObservation(status: number, json: unknown, checkedAtMs: number): TestObservation {
  const base = { status, checkedAtMs, observedAt: null, stateVersion: null, liveStatus: null };
  if (status === 401) return { ...base, phase: "denied", message: "The key was not accepted for this event (wrong, revoked, expired or malformed). Nothing else was learned." };
  if (status === 429) return { ...base, phase: "limited", message: "The key was rate limited. Wait and try again." };
  if (status >= 500 || status === 0) return { ...base, phase: "unavailable", message: "The state could not be read right now. That says nothing about the key." };
  const b = json as Record<string, unknown> | null;
  if (status === 200 && b && b.ok === true && b.apiVersion === 1 && isTime(b.observedAt) && typeof b.stateVersion === "number" && typeof b.liveStatus === "string") {
    return { phase: "ok", status, checkedAtMs, observedAt: b.observedAt, stateVersion: b.stateVersion, liveStatus: b.liveStatus, message: "The key was accepted and the endpoint returned the show's stored state." };
  }
  return { ...base, phase: "bad", message: "The answer was not in the documented shape, so nothing is claimed from it." };
}
