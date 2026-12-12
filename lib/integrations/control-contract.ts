// Settings 08: the Device control page's contract with the control routes, beyond the state read (control-view.ts). Pure and client-safe. Every success is proved by the CANONICAL stored row, bound to the event, the attempt and what was
// asked: a bare boolean, another event's row, a different attempt, different commands or a different lifetime is NEVER success (the caller treats it as an unknown outcome). A one-time pairing code appears here only as the string
// handed straight to the in-memory reveal.
import type { ControlArming } from "@/lib/integrations/control-view";
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const int = (x: unknown, min: number): x is number => typeof x === "number" && Number.isInteger(x) && x >= min;
const nstr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN = 60_000;

export type PairingStateName = "pending" | "used" | "expired" | "revoked";
export interface PairingView { id: string; eventId: string; label: string; createdAtMs: number; expiresAtMs: number; usedAtMs: number | null; revokedAtMs: number | null; version: number; attemptId: string | null; state: PairingStateName }
export function parsePairing(x: unknown, eventId: string): PairingView | null {
  if (!isObj(x) || typeof x.id !== "string" || !UUID.test(x.id) || x.eventId !== eventId || !nstr(x.label) || [...x.label].length > 60) return null;
  if (!num(x.createdAtMs) || !num(x.expiresAtMs) || x.expiresAtMs <= x.createdAtMs || !int(x.version, 1)) return null;
  if (!(x.usedAtMs === null || num(x.usedAtMs)) || !(x.revokedAtMs === null || num(x.revokedAtMs)) || !(x.attemptId === null || (typeof x.attemptId === "string" && UUID.test(x.attemptId)))) return null;
  if (x.state !== "pending" && x.state !== "used" && x.state !== "expired" && x.state !== "revoked") return null;
  if (x.state === "used" && x.usedAtMs === null) return null;
  if (x.state === "revoked" && x.revokedAtMs === null) return null;
  if ((x.state === "pending" || x.state === "expired") && (x.usedAtMs !== null || x.revokedAtMs !== null)) return null;
  return { id: x.id, eventId, label: x.label, createdAtMs: x.createdAtMs, expiresAtMs: x.expiresAtMs, usedAtMs: x.usedAtMs as number | null, revokedAtMs: x.revokedAtMs as number | null, version: x.version, attemptId: x.attemptId as string | null, state: x.state };
}
export type PairingsRead = { kind: "ready"; pairings: PairingView[]; now: number } | { kind: "off" };
export function parsePairingsRead(json: unknown, eventId: string): PairingsRead | null {
  if (!isObj(json)) return null;
  if (json.ok === false && json.code === "disabled") return { kind: "off" };
  if (json.ok !== true || json.eventId !== eventId || !Array.isArray(json.pairings) || json.pairings.length > 100 || !num(json.now) || json.now <= 0) return null;
  const seen = new Set<string>(); const out: PairingView[] = [];
  for (const raw of json.pairings) { const p = parsePairing(raw, eventId); if (!p || seen.has(p.id)) return null; seen.add(p.id); out.push(p); }
  return { kind: "ready", pairings: out, now: json.now };
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
export interface ArmSent { eventId: string; attemptId: string; commands: readonly string[]; minutes: number; expected: { showId: string; runId: string; issueVersion: number; epoch: number } }
export type ArmAck = { ok: true; arming: ControlArming; replay: boolean } | { ok: false };
/** Arm is confirmed only by the stored arming row for exactly this event, attempt, reviewed show/run/version and commands, one epoch after the one reviewed, with exactly the lifetime asked for (both times database-written). */
export function ackArm(json: unknown, sent: ArmSent): ArmAck {
  if (!isObj(json) || json.ok !== true || json.armed !== true || !isObj(json.arming)) return { ok: false };
  const a = json.arming;
  if (!nstr(a.id) || a.eventId !== sent.eventId || a.attemptId !== sent.attemptId || a.showId !== sent.expected.showId || a.runId !== sent.expected.runId || a.issueVersion !== sent.expected.issueVersion) return { ok: false };
  if (!Array.isArray(a.commands) || !a.commands.every((c) => typeof c === "string") || !sameSet(a.commands as string[], sent.commands)) return { ok: false };
  if (!num(a.armedAtMs) || !num(a.expiresAtMs) || a.expiresAtMs - a.armedAtMs !== sent.minutes * MIN) return { ok: false };
  // The ended-state is REQUIRED evidence: null = an active candidate, a time = an explicitly ended (disarmed/replaced) historical row. A missing field proves neither, so it is never repaired. A FRESH answer is the row as just written, so it can only be active.
  if (!("disarmedAtMs" in a) || !(a.disarmedAtMs === null || num(a.disarmedAtMs))) return { ok: false };
  if (a.disarmedAtMs !== null && json.replay !== true) return { ok: false };
  if (a.epoch !== sent.expected.epoch + 1) return { ok: false };
  if (!int(json.epoch, 1) || json.epoch < sent.expected.epoch + 1) return { ok: false };
  const arming: ControlArming = { id: a.id, eventId: sent.eventId, showId: a.showId as string, runId: a.runId as string, issueVersion: a.issueVersion as number, commands: a.commands as string[], armedAtMs: a.armedAtMs, expiresAtMs: a.expiresAtMs, disarmedAtMs: a.disarmedAtMs as number | null, disarmReason: null, epoch: a.epoch as number, attemptId: sent.attemptId };
  return { ok: true, arming, replay: json.replay === true };
}
export type DisarmAck = { ok: true; epoch: number; disarmedIds: string[]; replay: boolean } | { ok: false };
/** Disarm is confirmed only by the canonical answer for THIS event and attempt, with an epoch after the one the page last read (the kill fenced everything before it). The answer must carry the event it was made for (fresh and replay alike). */
export function ackDisarm(json: unknown, sent: { eventId: string; attemptId: string; viewedEpoch: number | null }): DisarmAck {
  if (!isObj(json) || json.ok !== true || json.armed !== false || json.eventId !== sent.eventId || json.attemptId !== sent.attemptId || !int(json.epoch, 1) || !Array.isArray(json.disarmedIds) || !json.disarmedIds.every((x) => typeof x === "string")) return { ok: false };
  if (sent.viewedEpoch !== null && json.epoch <= sent.viewedEpoch) return { ok: false };
  return { ok: true, epoch: json.epoch, disarmedIds: json.disarmedIds as string[], replay: json.replay === true };
}
export type PairAck = { ok: true; pairing: PairingView; code: string | null; replay: boolean } | { ok: false };
const CODE = /^\d{6}$/;
/** A pairing request is confirmed by the stored preparation for this event and attempt with the WHOLE name asked for and a ten-minute lifetime on the database clock. A fresh answer carries the code once; a replay never does. */
export function ackPair(json: unknown, sent: { eventId: string; attemptId: string; label: string }): PairAck {
  if (!isObj(json) || json.ok !== true) return { ok: false };
  const p = parsePairing(json.pairing, sent.eventId);
  if (!p || p.attemptId !== sent.attemptId || p.label !== sent.label || p.expiresAtMs - p.createdAtMs !== 10 * MIN) return { ok: false };
  if (json.replay === true) return json.code === undefined ? { ok: true, pairing: p, code: null, replay: true } : { ok: false };
  if (p.version !== 1 || p.state !== "pending" || json.secretAvailable !== true || typeof json.code !== "string" || !CODE.test(json.code)) return { ok: false };
  return { ok: true, pairing: p, code: json.code, replay: false };
}
export type RevokeAck = { ok: true; pairing: PairingView; already: boolean } | { ok: false };
export function ackRevokePairing(json: unknown, sent: { eventId: string; id: string; version: number }): RevokeAck {
  if (!isObj(json) || json.ok !== true) return { ok: false };
  const p = parsePairing(json.pairing, sent.eventId);
  if (!p || p.id !== sent.id || p.revokedAtMs === null || p.usedAtMs !== null || p.state !== "revoked") return { ok: false };
  if (json.alreadyRevoked === true) return { ok: true, pairing: p, already: true };
  return p.version === sent.version + 1 ? { ok: true, pairing: p, already: false } : { ok: false };
}

export const STATE_WORDS: Record<PairingStateName, string> = { pending: "Waiting (unused)", used: "Used", expired: "Expired", revoked: "Revoked" };
export function formatWhen(ms: number, timeZone?: string): string {
  try { return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(ms); } catch { return new Date(ms).toISOString(); }
}
