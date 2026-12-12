// Settings 06, Connections: the client-side contract for what the server's answers must PROVE before the page believes them, plus the plain-language status words. Pure.
// A read is validated completely (no `.map` over unchecked data, no invented health). A change is confirmed only by an operation-specific acknowledgement: this event's connection, the exact stored setup, the expected
// revision and state. Anything less is "not confirmed" (the shared lifecycle then calls the outcome unknown).
import { validateFeedSetup, type FeedSetup } from "@/lib/integrations/feed-adapter";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isInt = (v: unknown, min = 0): v is number => Number.isInteger(v) && (v as number) >= min;

export type HealthStatus = "ok" | "stale" | "failing" | "never";
export interface ConnHealth { status: HealthStatus; text: string; ageMinutes: number | null; pending: number; errors: number; nextAction: string }
export interface ConnView {
  id: string; label: string; enabled: boolean; archived: boolean; revision: number; host: string; setup: FeedSetup;
  destination: "ok" | "not_installed" | "revoked" | "invalid" | "unavailable";
  health: ConnHealth; deadLetters: { reason: string; at: string }[]; records: number;
  stateStatus: "ok" | "absent" | "corrupt"; stateProblem: string | null; copiedAt: string | null; copyFromEarlierSetup: boolean; testedAt: string | null;
  /** The SERVER's verdict, on its own clock, that the passed test is still recent enough to turn the connection on. A test that passed is history; this says whether it is currently usable. */
  testFresh: boolean;
  earlierCopy: { records: number; copiedAt: string | null } | null; rebuilding: { records: number } | null; scanPending: "full" | "incremental" | null;
}
export interface DestView { key: string; label: string; host: string }
export type Destinations = { availability: "ok" | "none" | "unavailable"; items: DestView[] };
export type ConnectionsRead = { kind: "off" } | { kind: "ready"; connectors: ConnView[]; destinations: Destinations; generatedAt: string };

function parseHealth(h: unknown): ConnHealth | null {
  if (!isObj(h) || !["ok", "stale", "failing", "never"].includes(String(h.status)) || typeof h.text !== "string" || typeof h.nextAction !== "string" || !isInt(h.pending) || !isInt(h.errors)) return null;
  if (!(h.ageMinutes === null || isInt(h.ageMinutes))) return null;
  return { status: h.status as HealthStatus, text: h.text, ageMinutes: h.ageMinutes as number | null, pending: h.pending as number, errors: h.errors as number, nextAction: h.nextAction };
}
export function parseConn(c: unknown): ConnView | null {
  if (!isObj(c) || typeof c.id !== "string" || !c.id || typeof c.label !== "string" || typeof c.enabled !== "boolean" || typeof c.archived !== "boolean" || !isInt(c.revision, 1) || typeof c.host !== "string") return null;
  const setup = validateFeedSetup(c.setup);
  const health = parseHealth(c.health);
  if (!setup.ok || !health || !isInt(c.records)) return null;
  if (!["ok", "not_installed", "revoked", "invalid", "unavailable"].includes(String(c.destination)) || !["ok", "absent", "corrupt"].includes(String(c.stateStatus))) return null;
  if (!Array.isArray(c.deadLetters) || !c.deadLetters.every((d) => isObj(d) && typeof d.reason === "string" && isIso(d.at))) return null;
  if (!(c.copiedAt === null || isIso(c.copiedAt)) || !(c.testedAt === null || isIso(c.testedAt)) || typeof c.copyFromEarlierSetup !== "boolean" || !(c.stateProblem === null || typeof c.stateProblem === "string")) return null;
  const ec = c.earlierCopy === undefined || c.earlierCopy === null ? null : isObj(c.earlierCopy) && isInt(c.earlierCopy.records) && (c.earlierCopy.copiedAt === null || isIso(c.earlierCopy.copiedAt)) ? { records: c.earlierCopy.records as number, copiedAt: c.earlierCopy.copiedAt as string | null } : undefined;
  const rb = c.rebuilding === undefined || c.rebuilding === null ? null : isObj(c.rebuilding) && isInt(c.rebuilding.records) ? { records: c.rebuilding.records as number } : undefined;
  const sp = c.scanPending === undefined || c.scanPending === null ? null : c.scanPending === "full" || c.scanPending === "incremental" ? c.scanPending : undefined;
  if (ec === undefined || rb === undefined || sp === undefined || !(c.testFresh === undefined || typeof c.testFresh === "boolean")) return null;
  return { id: c.id, label: c.label, enabled: c.enabled, archived: c.archived, revision: c.revision as number, host: c.host, setup: setup.value, destination: c.destination as ConnView["destination"], health, deadLetters: (c.deadLetters as { reason: string; at: string }[]).map((d) => ({ reason: d.reason, at: d.at })), records: c.records as number, stateStatus: c.stateStatus as ConnView["stateStatus"], stateProblem: c.stateProblem as string | null, copiedAt: c.copiedAt as string | null, copyFromEarlierSetup: c.copyFromEarlierSetup, testedAt: c.testedAt as string | null, testFresh: c.testFresh === undefined ? c.testedAt !== null : (c.testFresh as boolean), earlierCopy: ec, rebuilding: rb, scanPending: sp };
}
export function parseConnectionsRead(json: unknown): ConnectionsRead | null {
  if (!isObj(json) || json.ok !== true || !isIso(json.generatedAt)) return null;
  if (json.enabled === false) return { kind: "off" };
  if (json.enabled !== true || !Array.isArray(json.connectors) || !isObj(json.destinations)) return null;
  const d = json.destinations;
  if (!["ok", "none", "unavailable"].includes(String(d.availability)) || !Array.isArray(d.items) || !d.items.every((x) => isObj(x) && typeof x.key === "string" && typeof x.label === "string" && typeof x.host === "string")) return null;
  const connectors: ConnView[] = [];
  const seen = new Set<string>();
  for (const c of json.connectors) { const p = parseConn(c); if (!p || seen.has(p.id)) return null; seen.add(p.id); connectors.push(p); }
  const items = (d.items as DestView[]).map((x) => ({ key: x.key, label: x.label, host: x.host }));
  if ((d.availability === "none" && items.length > 0) || (d.availability === "unavailable" && items.length > 0)) return null;
  return { kind: "ready", connectors, destinations: { availability: d.availability as Destinations["availability"], items }, generatedAt: json.generatedAt as string };
}

export interface RecordsRead {
  connector: { id: string; label: string; revision: number; archived: boolean };
  provenance: { copiedAt: string | null; lastAttemptAt: string | null; copyFromEarlierSetup: boolean; note: string; which?: "current" | "earlier" };
  counts: { total: number; removed: number; archived: number; missing: number };
  items: { id: string; version: number; updatedAt: string; deleted: boolean; archived: boolean; missingAtSource: boolean; link: string | null; fields: { name: string; value: string | number | boolean | null; masked: boolean }[]; omitted: number }[];
  total: number; nextOffset: number | null; skipped: { at: string; reason: string; recordId: string | null }[];
}
export function parseRecordsRead(json: unknown, connectorId: string): RecordsRead | null {
  if (!isObj(json) || json.ok !== true || !isObj(json.connector) || json.connector.id !== connectorId || !isObj(json.provenance) || !isObj(json.counts) || !Array.isArray(json.items) || !Array.isArray(json.skipped) || !isInt(json.total)) return null;
  const itemsOk = json.items.every((i) => isObj(i) && typeof i.id === "string" && isInt(i.version) && isIso(i.updatedAt) && typeof i.deleted === "boolean" && typeof i.archived === "boolean" && typeof i.missingAtSource === "boolean" && Array.isArray(i.fields) && (i.fields as unknown[]).every((f) => isObj(f) && typeof f.name === "string" && typeof f.masked === "boolean") && (i.link === null || typeof i.link === "string"));
  const c = json.counts;
  if (!itemsOk || !isInt(c.total) || !isInt(c.removed) || !isInt(c.archived) || !isInt(c.missing) || !(json.nextOffset === null || isInt(json.nextOffset))) return null;
  if (!json.skipped.every((s) => isObj(s) && isIso(s.at) && typeof s.reason === "string")) return null;
  const p = json.provenance;
  if (typeof p.note !== "string" || !(p.copiedAt === null || isIso(p.copiedAt)) || typeof p.copyFromEarlierSetup !== "boolean") return null;
  return json as unknown as RecordsRead;
}

// ---- the form <-> setup ----
export interface SetupForm { label: string; binding: string; path: string; idField: string; versionField: string; updatedAtField: string; fields: string; linkPath: string }
export const blankForm = (): SetupForm => ({ label: "", binding: "", path: "/", idField: "id", versionField: "version", updatedAtField: "updated_at", fields: "name", linkPath: "" });
export const formFromConn = (c: Pick<ConnView, "label" | "setup">): SetupForm => ({ label: c.label, binding: c.setup.binding, path: c.setup.path, idField: c.setup.idField, versionField: c.setup.versionField, updatedAtField: c.setup.updatedAtField, fields: c.setup.fields.join(", "), linkPath: c.setup.linkPath ?? "" });
export const setupFromForm = (f: SetupForm) => ({ binding: f.binding, path: f.path.trim(), idField: f.idField.trim(), versionField: f.versionField.trim(), updatedAtField: f.updatedAtField.trim(), fields: f.fields.split(",").map((x) => x.trim()).filter(Boolean), ...(f.linkPath.trim() ? { linkPath: f.linkPath.trim() } : {}) });
/** A stable text for "this exact setup" (the setup only; the name is not part of what a test proves). */
export const setupSignature = (f: SetupForm) => JSON.stringify([f.binding, f.path.trim(), f.idField.trim(), f.versionField.trim(), f.updatedAtField.trim(), f.fields.split(",").map((x) => x.trim()).filter(Boolean), f.linkPath.trim()]);
export const sameForm = (a: SetupForm, b: SetupForm) => a.label.trim() === b.label.trim() && setupSignature(a) === setupSignature(b);
export function validateForm(f: SetupForm): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!f.label.trim()) errors.label = "Give the connection a name.";
  else if ([...f.label.trim()].length > 80) errors.label = "Keep the name to 80 characters or fewer.";
  const v = validateFeedSetup(setupFromForm(f));
  if (!v.ok) Object.assign(errors, v.errors);
  return errors;
}

// ---- acknowledgements ----
const canon = (o: unknown): string => JSON.stringify(o, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const sameSetup = (a: unknown, b: FeedSetup) => { const v = validateFeedSetup(a); const w = validateFeedSetup(b); return v.ok && w.ok && canon(v.value) === canon(w.value); };
export function ackCreate(j: unknown, sent: { id: string; label: string; setup: FeedSetup }): { ok: true; revision: number; replayed: boolean } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.id !== sent.id || j.label !== sent.label || j.enabled !== false || j.archived !== false || !isInt(j.revision, 1) || !sameSetup(j.config, sent.setup)) return { ok: false };
  return { ok: true, revision: j.revision as number, replayed: j.replayed === true };
}
export function ackUpdate(j: unknown, sent: { id: string; label: string; setup: FeedSetup; fromRevision: number; wasEnabled: boolean; changedSetup: boolean }): { ok: true; revision: number; paused: boolean } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.id !== sent.id || j.label !== sent.label || j.revision !== sent.fromRevision + 1 || typeof j.enabled !== "boolean" || !sameSetup(j.config, sent.setup)) return { ok: false };
  if (sent.changedSetup && j.enabled !== false) return { ok: false }; // a changed setup pauses
  if (!sent.changedSetup && j.enabled !== sent.wasEnabled) return { ok: false };
  return { ok: true, revision: j.revision as number, paused: j.enabled === false && sent.wasEnabled };
}
export function ackToggle(j: unknown, sent: { id: string; fromRevision: number; enable: boolean }): { ok: true; revision: number } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.id !== sent.id || j.revision !== sent.fromRevision + 1 || j.enabled !== sent.enable) return { ok: false };
  return { ok: true, revision: j.revision as number };
}
export function ackArchive(j: unknown, sent: { id: string; fromRevision: number; archive: boolean }): { ok: true; revision: number } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.id !== sent.id || j.revision !== sent.fromRevision + 1 || j.archived !== sent.archive || j.enabled !== false) return { ok: false };
  return { ok: true, revision: j.revision as number };
}
/** A copy is confirmed only when the server says it COMMITTED a complete copy. A fetched-but-not-saved answer is never confirmation. */
export function ackSync(j: unknown): { ok: true; version: number; created: number; updated: number; removed: number; note: string | null } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.committed !== true || j.saved !== true || j.outcome !== "complete" || !isInt(j.version, 1) || !isObj(j.report)) return { ok: false };
  const r = j.report;
  if (!isInt(r.created) || !isInt(r.updated) || !isInt(r.deletedAtSource)) return { ok: false };
  return { ok: true, version: j.version as number, created: r.created as number, updated: r.updated as number, removed: r.deletedAtSource as number, note: typeof j.note === "string" ? j.note : null };
}
export interface TestResult { records: number; hasMore: boolean; sample: { id: string; version: number; updatedAt: string; link: string | null; fields: { name: string; value: string | number | boolean | null; masked: boolean }[]; omitted: number }[] }
export function ackTest(j: unknown): { ok: true; result: TestResult } | { ok: false } {
  if (!isObj(j) || j.ok !== true || j.saved !== false || j.evidenceRecorded !== true || !isInt(j.records) || typeof j.hasMore !== "boolean" || !Array.isArray(j.sample)) return { ok: false };
  const sample = j.sample.every((s) => isObj(s) && typeof s.id === "string" && isInt(s.version) && isIso(s.updatedAt) && (s.link === null || typeof s.link === "string") && Array.isArray(s.fields) && (s.fields as unknown[]).every((f) => isObj(f) && typeof f.name === "string" && typeof f.masked === "boolean"));
  return sample ? { ok: true, result: { records: j.records as number, hasMore: j.hasMore, sample: j.sample as TestResult["sample"] } } : { ok: false };
}

// ---- words ----
export type StatusWord = "Archived" | "Paused" | "Needs attention" | "Out of date" | "Ready to sync" | "Up to date";
/** The status a person sees, backed by evidence: enabled is not "recently synchronised", and the last committed copy is not the freshness of this page's read. */
export function statusWord(c: ConnView): StatusWord {
  if (c.archived) return "Archived";
  if (!c.enabled) return "Paused";
  if (c.stateStatus === "corrupt" || c.health.status === "failing" || c.destination !== "ok") return "Needs attention";
  if (c.health.status === "stale") return "Out of date";
  if (c.health.status === "never") return "Ready to sync";
  return "Up to date";
}
export function formatWhen(iso: string | null, timeZone: string | undefined, nowMs: number): string {
  if (!iso) return "never";
  const ms = Date.parse(iso);
  let when: string;
  try { when = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(ms); } catch { when = new Date(ms).toISOString(); }
  const min = Math.max(0, Math.round((nowMs - ms) / 60_000));
  const age = min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
  return `${when} (${age})`;
}
