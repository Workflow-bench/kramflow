import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "./db-errors";

// Inventory KF-257: slow services (email, ERP, rentals) are reached through a DURABLE outbox, never from the Go path. Accepting a
// live command may at most INSERT one row here (a local database write); delivery happens later, elsewhere, with retry and backoff,
// and its failure can never fail, delay or undo a command. Nothing in the live path calls a provider directly (a source audit in
// lib/server/outbox.test.ts holds that line).
//
// STATUS, honestly: this is the queue and its rules. No sender is connected: nothing reads the outbox and delivers it yet, and no
// live command enqueues anything yet. The table is part of the prepared, unapplied migration 20261030090000_live_execution.sql.

export type OutboxStatus = "pending" | "sending" | "sent" | "failed" | "dead";
export const MAX_ATTEMPTS = 8;

/** Seconds to wait before attempt n+1 (n >= 1): 5s, 10s, 20s ... capped at 15 minutes. Deterministic; a sender may add jitter. */
export function backoffSeconds(attempts: number): number {
  return Math.min(900, 5 * 2 ** Math.max(0, attempts - 1));
}

export type EnqueueResult = { enabled: false } | { enabled: true; queued: boolean; duplicate: boolean };

export async function enqueue(client: SupabaseClient, input: { eventId: string | null; kind: string; payload: Record<string, unknown>; dedupeKey?: string }): Promise<EnqueueResult> {
  try {
    const { error } = await client.from("outbox").insert({ event_id: input.eventId, kind: input.kind.slice(0, 60), payload: input.payload, dedupe_key: input.dedupeKey ?? null });
    if (!error) return { enabled: true, queued: true, duplicate: false };
    if (notEnabled(error)) return { enabled: false };
    if ((error as { code?: string }).code === "23505") return { enabled: true, queued: false, duplicate: true }; // the same message was already queued
    return { enabled: true, queued: false, duplicate: false };
  } catch {
    return { enabled: true, queued: false, duplicate: false };
  }
}

/** What a sender does with one attempt's result. A permanent failure or too many tries ends in "dead": kept, visible, never silently dropped. */
export function nextState(attempts: number, result: { ok: true } | { ok: false; permanent: boolean; error: string }, now: number): { status: OutboxStatus; attempts: number; nextAttemptAt: number | null; lastError: string | null } {
  if (result.ok) return { status: "sent", attempts: attempts + 1, nextAttemptAt: null, lastError: null };
  const made = attempts + 1;
  if (result.permanent || made >= MAX_ATTEMPTS) return { status: "dead", attempts: made, nextAttemptAt: null, lastError: result.error.slice(0, 500) };
  return { status: "failed", attempts: made, nextAttemptAt: now + backoffSeconds(made) * 1000, lastError: result.error.slice(0, 500) };
}
