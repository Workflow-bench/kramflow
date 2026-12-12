import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { blockedBy, isActive, MAX_LOCKS_PER_PERSON, validateLockInput, type RowLock } from "@/lib/domain/row-locks";
import { notEnabled } from "@/lib/server/db-errors";
import { acquireLockAtomic, releaseLockAtomic } from "@/lib/server/atomic-ops";

// Row locks (KF-066), the server half. Prepared migration 20261102090000_p2_editorial.sql; UNAPPLIED. Without the table nothing is locked and the
// routes say so (the Plan then offers no lock control), they never pretend a lock exists.
type Row = Record<string, unknown>;
const toLock = (r: Row): RowLock => ({ programId: r.program_id as string, eventId: r.event_id as string, ownerUserId: r.owner_user_id as string, ownerName: r.owner_name as string, reason: r.reason as string, createdAt: r.created_at as string, expiresAt: r.expires_at as string });

export type LockList = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; locks: RowLock[] };
export async function listLocks(client: SupabaseClient, eventId: string, nowMs = Date.now()): Promise<LockList> {
  const { data, error } = await client.from("program_locks").select("*").eq("event_id", eventId);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  return { enabled: true, ok: true, locks: ((data ?? []) as Row[]).map(toLock).filter((l) => isActive(l, nowMs)) };
}

export type AcquireResult =
  | { kind: "acquired"; lock: RowLock }
  | { kind: "held"; lock: RowLock }
  | { kind: "invalid"; error: string }
  | { kind: "unknown_cue" }
  | { kind: "too_many" }
  | { kind: "disabled" }
  | { kind: "error" };

export async function acquireLock(client: SupabaseClient, a: { eventId: string; programId: string; userId: string; userName: string; reason: unknown; minutes?: unknown; nowMs?: number }): Promise<AcquireResult> {
  const v = validateLockInput(a.reason, a.minutes);
  if (!v.ok) return { kind: "invalid", error: v.error };
  const now = a.nowMs ?? Date.now();
  const cue = await client.from("programs").select("id").eq("id", a.programId).eq("event_id", a.eventId).maybeSingle();
  if (cue.error) return { kind: "error" };
  if (!cue.data) return { kind: "unknown_cue" };
  // One atomic decision (R1 F3): the database function takes the lock for exactly one of any number of simultaneous callers. No read-then-upsert here, and no fallback when the
  // function is not installed: "unavailable" is reported as disabled so nothing claims a lock that was not really taken.
  const r = await acquireLockAtomic(client, { eventId: a.eventId, programId: a.programId, userId: a.userId, userName: a.userName.slice(0, 120) || "Someone", reason: v.reason, nowMs: now, expiresMs: now + v.minutes * 60_000, maxPerPerson: MAX_LOCKS_PER_PERSON });
  if (r.kind === "unavailable") return { kind: "disabled" };
  if (r.kind === "error") return { kind: "error" };
  if (r.kind === "too_many") return { kind: "too_many" };
  return { kind: r.kind, lock: toLock(r.lock) };
}

export type ReleaseResult = { kind: "released"; by: "holder" | "owner" } | { kind: "not_locked" } | { kind: "forbidden"; lock: RowLock } | { kind: "disabled" } | { kind: "error" };
/** The holder may release. Anyone else may only release if they are the event owner AND say so (`force`): a deliberate unlock, recorded by the caller. */
export async function releaseLock(client: SupabaseClient, a: { eventId: string; programId: string; userId: string; isEventOwner: boolean; force?: boolean; nowMs?: number }): Promise<ReleaseResult> {
  const all = await listLocks(client, a.eventId, a.nowMs);
  if (!all.enabled) return { kind: "disabled" };
  if (!all.ok) return { kind: "error" };
  const l = all.locks.find((x) => x.programId === a.programId);
  if (!l) return { kind: "not_locked" };
  const holder = l.ownerUserId === a.userId;
  if (!holder && !(a.isEventOwner && a.force)) return { kind: "forbidden", lock: l };
  // Fenced to the lock that was inspected: if someone else took it meanwhile, it is not deleted.
  const del = await releaseLockAtomic(client, { eventId: a.eventId, programId: a.programId, ownerUserId: l.ownerUserId, createdAt: l.createdAt });
  if (del.kind === "unavailable") return { kind: "disabled" };
  if (del.kind === "error") return { kind: "error" };
  if (del.kind === "changed") return del.lock ? { kind: "forbidden", lock: toLock(del.lock) } : { kind: "not_locked" };
  return { kind: "released", by: holder ? "holder" : "owner" };
}

/** Called by every cue-writing route. null = free to write; otherwise a 423 that says who holds what. A missing table means nothing is locked. */
export async function lockGuard(client: SupabaseClient, eventId: string, programIds: readonly string[], userId: string, nowMs = Date.now()): Promise<NextResponse | null> {
  const all = await listLocks(client, eventId, nowMs);
  if (!all.enabled) return null;
  if (!all.ok) return NextResponse.json({ ok: false, code: "lock_check_failed", error: "Couldn't check whether this cue is locked, so nothing was changed. Try again." }, { status: 503 });
  const held = blockedBy(all.locks, programIds, userId, nowMs);
  if (held.length === 0) return null;
  return NextResponse.json({ ok: false, code: "locked", error: `${held[0].ownerName} is editing this (${held[0].reason}). Nothing was changed.`, locks: held.map((l) => ({ programId: l.programId, ownerName: l.ownerName, reason: l.reason, expiresAt: l.expiresAt })) }, { status: 423 });
}
