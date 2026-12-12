import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";

// The atomic server-side operations a shared constraint needs (R1 F3): one lock holder per cue, one seat per accepted offer, one chosen option per shortage. A check followed by
// a write on SEPARATE statements cannot protect a limit shared by several rows, so these are prepared database functions (supabase/migrations/20261102..., 20261103...) that
// serialise on a shared key inside one transaction. If the function is not installed the caller gets `unavailable` and must refuse: there is NO fallback to an ordinary write,
// because that would claim a protection that is not there. Application tests run a MODEL of each function; only the prepared two-session SQL tests can show the database does it.
type Row = Record<string, unknown>;
export type Unavailable = { kind: "unavailable" };

const isMissingFn = (e: { code?: string; message?: string } | null | undefined) => !!e && (e.code === "PGRST202" || e.code === "42883" || /could not find the function|does not exist/i.test(e.message ?? ""));
async function call(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<{ data: Row | null } | Unavailable | { kind: "error" }> {
  const r = await client.rpc(fn, args);
  if (r.error) return isMissingFn(r.error) || notEnabled(r.error) ? { kind: "unavailable" } : { kind: "error" };
  return { data: (r.data ?? null) as Row | null };
}

export type ClaimResult = { kind: "ok"; row: Row } | { kind: "full" } | { kind: "conflict"; current: Row | null } | { kind: "not_found" } | Unavailable | { kind: "error" };
/**
 * Move one record to `to` ONLY IF fewer than `capacity` other records of the same kind and group are already in one of `counted` states, all inside one transaction that is
 * serialised on (event, kind, group). The version must still match. Used for seats on a requirement (capacity = quantity) and for one chosen option per shortage (capacity 1).
 */
export async function claimExclusive(client: SupabaseClient, a: { eventId: string; id: string; version: number; to: string; userId: string; kind: string; groupField: string; groupKey: string; capacity: number; counted: readonly string[]; reason?: string }): Promise<ClaimResult> {
  const r = await call(client, "ops_claim_exclusive", { p_event_id: a.eventId, p_id: a.id, p_version: a.version, p_to: a.to, p_user: a.userId, p_kind: a.kind, p_group_field: a.groupField, p_group_key: a.groupKey, p_capacity: a.capacity, p_counted: [...a.counted], p_reason: a.reason ?? null });
  if (!("data" in r)) return r;
  const d = r.data;
  if (!d || typeof d.status !== "string") return { kind: "error" };
  if (d.status === "ok" && d.row) return { kind: "ok", row: d.row as Row };
  if (d.status === "full") return { kind: "full" };
  if (d.status === "conflict") return { kind: "conflict", current: (d.row as Row | undefined) ?? null };
  if (d.status === "not_found") return { kind: "not_found" };
  return { kind: "error" };
}

export type LockOp = { kind: "acquired"; lock: Row } | { kind: "held"; lock: Row } | { kind: "too_many" } | Unavailable | { kind: "error" };
/** Take (or renew, if the caller already holds it) the lock on a cue. Exactly one of any number of simultaneous callers is told `acquired`. */
export async function acquireLockAtomic(client: SupabaseClient, a: { eventId: string; programId: string; userId: string; userName: string; reason: string; nowMs: number; expiresMs: number; maxPerPerson: number }): Promise<LockOp> {
  const r = await call(client, "ops_acquire_lock", { p_event_id: a.eventId, p_program_id: a.programId, p_user: a.userId, p_user_name: a.userName, p_reason: a.reason, p_now: new Date(a.nowMs).toISOString(), p_expires: new Date(a.expiresMs).toISOString(), p_max: a.maxPerPerson });
  if (!("data" in r)) return r;
  const d = r.data;
  if (d?.status === "acquired" && d.lock) return { kind: "acquired", lock: d.lock as Row };
  if (d?.status === "held" && d.lock) return { kind: "held", lock: d.lock as Row };
  if (d?.status === "too_many") return { kind: "too_many" };
  return { kind: "error" };
}
export type ReleaseOp = { kind: "released" } | { kind: "changed"; lock: Row | null } | Unavailable | { kind: "error" };
/** Delete the lock ONLY IF it is still the one that was inspected (same holder, same acquisition time). A lock someone else took meanwhile is left alone. */
export async function releaseLockAtomic(client: SupabaseClient, a: { eventId: string; programId: string; ownerUserId: string; createdAt: string }): Promise<ReleaseOp> {
  const r = await call(client, "ops_release_lock", { p_event_id: a.eventId, p_program_id: a.programId, p_owner: a.ownerUserId, p_created_at: a.createdAt });
  if (!("data" in r)) return r;
  const d = r.data;
  if (d?.status === "released") return { kind: "released" };
  if (d?.status === "changed") return { kind: "changed", lock: (d.lock as Row | undefined) ?? null };
  return { kind: "error" };
}

export type GroupResult = { kind: "ok"; moved: string[] } | { kind: "conflict"; id: string | null } | { kind: "refused"; reason: string } | Unavailable | { kind: "error" };
/**
 * Move a group of cues (and optionally their section) to another show in ONE transaction (KF-060/061): every cue must still be at the version that was previewed, nothing is touched
 * unless all of them are, and the section and its cues move together. Prepared function ops_move_cues; when it is not installed the answer is `unavailable` and NOTHING is written: a
 * loop of single updates with cleanup would not be atomic and is not offered.
 */
export async function moveCuesAtomic(client: SupabaseClient, a: { eventId: string; userId: string; versions: Record<string, number>; targetSessionId: string; targetPartitionId: string | null; sectionId: string | null }): Promise<GroupResult> {
  const r = await call(client, "ops_move_cues", { p_event_id: a.eventId, p_user: a.userId, p_versions: a.versions, p_target_session: a.targetSessionId, p_target_partition: a.targetPartitionId, p_section: a.sectionId });
  if (!("data" in r)) return r;
  const d = r.data;
  if (d?.status === "ok" && Array.isArray(d.moved)) return { kind: "ok", moved: d.moved as string[] };
  if (d?.status === "conflict") return { kind: "conflict", id: (d.id as string | undefined) ?? null };
  if (d?.status === "refused") return { kind: "refused", reason: String(d.reason ?? "refused") };
  return { kind: "error" };
}
/** Delete a group of cues together or not at all, each snapshotted into Deleted cues first, in one transaction (prepared function ops_delete_cues). */
export async function deleteCuesAtomic(client: SupabaseClient, a: { eventId: string; userId: string; userName: string; versions: Record<string, number> }): Promise<GroupResult> {
  const r = await call(client, "ops_delete_cues", { p_event_id: a.eventId, p_user: a.userId, p_user_name: a.userName, p_versions: a.versions });
  if (!("data" in r)) return r;
  const d = r.data;
  if (d?.status === "ok" && Array.isArray(d.deleted)) return { kind: "ok", moved: d.deleted as string[] };
  if (d?.status === "conflict") return { kind: "conflict", id: (d.id as string | undefined) ?? null };
  if (d?.status === "refused") return { kind: "refused", reason: String(d.reason ?? "refused") };
  return { kind: "error" };
}
