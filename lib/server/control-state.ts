import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { armingStatus, newPairing, PAIR_MINUTES, type Arming, type ControlAction, type Receipt, type Stage } from "@/lib/integrations/control";

// Persistence for what is ARMED, the stages external commands reached, and pairing preparation (KF-316..320, Settings 08). It records state only: external control is OFF in the application and nothing here can send a command.
// Every WRITE is one database function (supabase/migrations/20261120090000_device_control_lifecycle.sql) that locks, checks and writes in one transaction and answers with the canonical stored row. Without the prepared migrations every call
// answers { enabled: false } and the screen says so; nothing is kept in memory as a substitute.
type Row = Record<string, unknown>;
export type Out<T> = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; value: T };
const unavailable = (e: { code?: string; message?: string }): { enabled: false } | { enabled: true; ok: false } => (notEnabled(e) || missingFunction(e) ? { enabled: false } : { enabled: true, ok: false });
const isObj = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const ms = (v: unknown): number | null => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : t; };

/** A canonical arming as stored, or null when the database's answer is not a complete, consistent row. */
export interface StoredArming extends Arming { eventId: string; showId: string | null; epoch: number | null; attemptId: string | null; disarmReason: "disarm" | "replaced" | null }
export function toArming(r: unknown): StoredArming | null {
  if (!isObj(r) || typeof r.id !== "string" || typeof r.event_id !== "string" || typeof r.run_id !== "string" || !r.run_id) return null;
  const v = r.issue_version; const cmds = r.commands;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || !Array.isArray(cmds) || cmds.length < 1 || cmds.some((c) => typeof c !== "string")) return null;
  const armed = ms(r.armed_at), exp = ms(r.expires_at); if (armed === null || exp === null || exp <= armed) return null;
  const dis = r.disarmed_at === null || r.disarmed_at === undefined ? null : ms(r.disarmed_at); if (r.disarmed_at != null && dis === null) return null;
  return { id: r.id, eventId: r.event_id, showId: typeof r.show_id === "string" ? r.show_id : null, runId: r.run_id, issueVersion: v, commands: cmds as ControlAction[], armedBy: typeof r.armed_by === "string" ? r.armed_by : "", armedAtMs: armed, expiresAtMs: exp, disarmedAtMs: dis,
    epoch: typeof r.epoch === "number" ? r.epoch : null, attemptId: typeof r.attempt_id === "string" ? r.attempt_id : null, disarmReason: r.disarm_reason === "disarm" || r.disarm_reason === "replaced" ? r.disarm_reason : null };
}
export interface StoredPairing { id: string; eventId: string; label: string; createdAtMs: number; expiresAtMs: number; usedAtMs: number | null; revokedAtMs: number | null; version: number; attemptId: string | null }
export type PairingState = "pending" | "used" | "expired" | "revoked";
export const pairingState = (p: StoredPairing, nowMs: number): PairingState => (p.usedAtMs !== null ? "used" : p.revokedAtMs !== null ? "revoked" : nowMs >= p.expiresAtMs ? "expired" : "pending");
export function toPairing(r: unknown): StoredPairing | null {
  if (!isObj(r) || typeof r.id !== "string" || typeof r.event_id !== "string" || typeof r.label !== "string" || !r.label) return null;
  const created = ms(r.created_at), exp = ms(r.expires_at); if (created === null || exp === null || exp <= created) return null;
  const used = r.used_at == null ? null : ms(r.used_at), rev = r.revoked_at == null ? null : ms(r.revoked_at);
  if ((r.used_at != null && used === null) || (r.revoked_at != null && rev === null)) return null;
  if (typeof r.version !== "number" || !Number.isInteger(r.version) || r.version < 1) return null;
  return { id: r.id, eventId: r.event_id, label: r.label, createdAtMs: created, expiresAtMs: exp, usedAtMs: used, revokedAtMs: rev, version: r.version, attemptId: typeof r.attempt_id === "string" ? r.attempt_id : null };
}

/** One coherent read of the control state on the DATABASE clock: the epoch, the latest arming, and "now". */
export interface Snapshot { epoch: number; nowMs: number; arming: StoredArming | null }
export async function readSnapshot(db: SupabaseClient, eventId: string): Promise<Out<Snapshot>> {
  const { data, error } = await db.rpc("control_snapshot", { p_event: eventId });
  if (error) return unavailable(error);
  if (!isObj(data) || typeof data.epoch !== "number" || !Number.isInteger(data.epoch) || data.epoch < 0 || (typeof data.now_ms !== "number" && typeof data.now_ms !== "string") || !Number.isFinite(Number(data.now_ms))) return { enabled: true, ok: false };
  const arming = data.arming === null ? null : toArming(data.arming);
  if (data.arming !== null && !arming) return { enabled: true, ok: false };
  return { enabled: true, ok: true, value: { epoch: data.epoch, nowMs: Number(data.now_ms), arming } };
}
export async function recentReceipts(db: SupabaseClient, eventId: string, limit = 30): Promise<Out<Receipt[]>> {
  const { data, error } = await db.from("control_receipts").select("command_id, stage, at, detail").eq("event_id", eventId).order("at", { ascending: false }).limit(limit);
  if (error) return unavailable(error);
  const rows = (data ?? []) as Row[]; const out: Receipt[] = [];
  for (const r of rows) { const at = ms(r.at); if (typeof r.command_id !== "string" || typeof r.stage !== "string" || at === null) return { enabled: true, ok: false }; out.push({ commandId: r.command_id, stage: r.stage as Stage, atMs: at, detail: typeof r.detail === "string" ? r.detail : undefined }); }
  return { enabled: true, ok: true, value: out };
}

type ArmDone = { arming: StoredArming; epoch: number; replaced: string[] };
export type ArmResult = ({ kind: "ok" } & ArmDone) | ({ kind: "replay" } & ArmDone) | { kind: "stale"; epoch: number } | { kind: "stale_run"; current: RunCurrent | null } | { kind: "no_run"; current: RunCurrent | null } | { kind: "run_unavailable" } | { kind: "conflict" } | { kind: "invalid" };
/** What the DATABASE found running at the moment it refused an Arm (read under the same locks), never a value the caller supplied. */
export interface RunCurrent { showId: string | null; runId: string | null; issueVersion: number | null }
const toCurrent = (x: unknown): RunCurrent | null => (isObj(x) && (x.showId === null || typeof x.showId === "string") && (x.runId === null || typeof x.runId === "string") && (x.issueVersion === null || (typeof x.issueVersion === "number" && Number.isInteger(x.issueVersion))) ? { showId: x.showId as string | null, runId: x.runId as string | null, issueVersion: x.issueVersion as number | null } : null);
export async function armIntent(db: SupabaseClient, a: { eventId: string; userId: string; attemptId: string; showId: string; runId: string; issueVersion: number; commands: ControlAction[]; minutes: number; expectedEpoch: number }): Promise<Out<ArmResult>> {
  const { data, error } = await db.rpc("control_arm", { p_event: a.eventId, p_actor: a.userId, p_attempt: a.attemptId, p_show: a.showId, p_run: a.runId, p_issue_version: a.issueVersion, p_commands: a.commands, p_minutes: a.minutes, p_expected_epoch: a.expectedEpoch });
  if (error) return unavailable(error);
  if (!isObj(data) || typeof data.status !== "string") return { enabled: true, ok: false };
  if (data.status === "stale") return typeof data.epoch === "number" ? { enabled: true, ok: true, value: { kind: "stale", epoch: data.epoch } } : { enabled: true, ok: false };
  if (data.status === "stale_run" || data.status === "no_run") return { enabled: true, ok: true, value: { kind: data.status, current: toCurrent(data.current) } };
  if (data.status === "run_unavailable") return { enabled: true, ok: true, value: { kind: "run_unavailable" } };
  if (data.status === "ok" || data.status === "replay") {
    const arming = toArming(data.arming);
    if (!arming || arming.eventId !== a.eventId || typeof data.epoch !== "number") return { enabled: true, ok: false };
    const done: ArmDone = { arming, epoch: data.epoch, replaced: Array.isArray(data.replaced) ? (data.replaced as unknown[]).filter((x): x is string => typeof x === "string") : [] };
    return { enabled: true, ok: true, value: data.status === "ok" ? { kind: "ok", ...done } : { kind: "replay", ...done } };
  }
  return { enabled: true, ok: true, value: { kind: data.status === "conflict" ? "conflict" : "invalid" } };
}
export type DisarmResult = { kind: "ok" | "replay"; epoch: number; disarmedIds: string[]; attemptId: string };
export async function disarmNow(db: SupabaseClient, a: { eventId: string; userId: string; attemptId: string }): Promise<Out<DisarmResult>> {
  const { data, error } = await db.rpc("control_disarm", { p_event: a.eventId, p_actor: a.userId, p_attempt: a.attemptId });
  if (error) return unavailable(error);
  if (!isObj(data) || (data.status !== "ok" && data.status !== "replay") || typeof data.epoch !== "number" || !Array.isArray(data.disarmed) || data.attempt_id !== a.attemptId) return { enabled: true, ok: false };
  return { enabled: true, ok: true, value: { kind: data.status, epoch: data.epoch, disarmedIds: (data.disarmed as unknown[]).filter((x): x is string => typeof x === "string"), attemptId: a.attemptId } };
}

export type PairResult = { kind: "ok"; pairing: StoredPairing; code: string } | { kind: "replay"; pairing: StoredPairing } | { kind: "conflict" } | { kind: "limit" } | { kind: "invalid_label" } | { kind: "invalid" };
const COLLISION_TRIES = 5;
/** Makes ONE pairing preparation. The code is drawn here and only its hash is sent; a collision with a live code draws a NEW candidate. A replay never has a code to return (only a hash is stored). */
export async function createPairing(db: SupabaseClient, a: { eventId: string; userId: string; attemptId: string; label: string }): Promise<Out<PairResult>> {
  for (let i = 0; i < COLLISION_TRIES; i++) {
    const p = newPairing(Date.now(), PAIR_MINUTES);
    const { data, error } = await db.rpc("control_pair_create", { p_event: a.eventId, p_actor: a.userId, p_attempt: a.attemptId, p_label: a.label, p_code_hash: p.hash, p_minutes: PAIR_MINUTES });
    if (error) return unavailable(error);
    if (!isObj(data) || typeof data.status !== "string") return { enabled: true, ok: false };
    if (data.status === "code_collision") continue;
    if (data.status === "ok" || data.status === "replay") {
      const pairing = toPairing(data.pairing);
      if (!pairing || pairing.eventId !== a.eventId || pairing.attemptId !== a.attemptId) return { enabled: true, ok: false };
      return { enabled: true, ok: true, value: data.status === "ok" ? { kind: "ok", pairing, code: p.code } : { kind: "replay", pairing } };
    }
    return { enabled: true, ok: true, value: { kind: data.status === "conflict" ? "conflict" : data.status === "limit" ? "limit" : data.status === "invalid_label" ? "invalid_label" : "invalid" } };
  }
  return { enabled: true, ok: false };
}
export async function listPairings(db: SupabaseClient, eventId: string): Promise<Out<StoredPairing[]>> {
  const { data, error } = await db.from("control_pairings").select("id, event_id, label, created_at, expires_at, used_at, revoked_at, version, attempt_id").eq("event_id", eventId).order("created_at", { ascending: false }).limit(50);
  if (error) return unavailable(error);
  const out: StoredPairing[] = [];
  for (const r of (data ?? []) as Row[]) { const p = toPairing(r); if (!p || p.eventId !== eventId) return { enabled: true, ok: false }; out.push(p); }
  return { enabled: true, ok: true, value: out };
}
export type RevokeResult = { kind: "ok"; pairing: StoredPairing } | { kind: "already_revoked" | "used" | "expired" | "stale"; pairing: StoredPairing | null } | { kind: "not_found" };
export async function revokePairing(db: SupabaseClient, a: { eventId: string; userId: string; id: string; version: number }): Promise<Out<RevokeResult>> {
  const { data, error } = await db.rpc("control_pair_revoke", { p_event: a.eventId, p_id: a.id, p_version: a.version, p_actor: a.userId });
  if (error) return unavailable(error);
  if (!isObj(data) || typeof data.status !== "string") return { enabled: true, ok: false };
  const pairing = data.pairing === undefined ? null : toPairing(data.pairing);
  if (data.status === "not_found") return { enabled: true, ok: true, value: { kind: "not_found" } };
  if (data.status === "ok") return pairing && pairing.id === a.id && pairing.eventId === a.eventId && pairing.revokedAtMs !== null ? { enabled: true, ok: true, value: { kind: "ok", pairing } } : { enabled: true, ok: false };
  if (data.status === "already_revoked" || data.status === "used" || data.status === "expired" || data.status === "stale") return { enabled: true, ok: true, value: { kind: data.status, pairing } };
  return { enabled: true, ok: false };
}
/** Redeem a code: valid, unexpired (DATABASE clock), unused and unrevoked, under a row lock, so redemption and revocation of one code cannot both win. No credential is issued here: no adapter exists. */
export async function redeemCode(db: SupabaseClient, code: string): Promise<Out<{ eventId: string; label: string } | null>> {
  if (!/^\d{6}$/.test(code)) return { enabled: true, ok: true, value: null };
  const { data, error } = await db.rpc("control_pair_redeem", { p_hash: createHash("sha256").update(code).digest("hex") });
  if (error) return unavailable(error);
  if (!isObj(data)) return { enabled: true, ok: false };
  if (data.status === "invalid") return { enabled: true, ok: true, value: null };
  if (data.status === "ok" && typeof data.event_id === "string" && typeof data.label === "string") return { enabled: true, ok: true, value: { eventId: data.event_id, label: data.label } };
  return { enabled: true, ok: false };
}
export { armingStatus };
