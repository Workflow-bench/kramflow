import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Inventory KF-134/135. Server side of idempotent live commands.
//
// This module is only the TypeScript half. The atomic half is the SQL function
// apply_live_command (supabase/migrations/20261028090000_live_command_receipts.sql),
// PREPARED and NOT APPLIED. Until that migration is applied AND an operator sets
// LIVE_COMMAND_RECEIPTS=on, nothing here runs and the live route answers exactly as
// before, with no claim of idempotency. There is deliberately no in-memory or
// "best effort" receipt: with many serverless instances it would claim a
// guarantee it cannot give.

export const COMMAND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function receiptsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LIVE_COMMAND_RECEIPTS === "on";
}

/** Stable JSON: keys sorted at every depth, so the same command always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/**
 * What a command IS, independent of its id: event, actor, device, action and the arguments that
 * decide its effect. Retries of one command hash the same; a reused id with anything different
 * does not.
 */
export function commandPayloadHash(input: { eventId: string; actor: string; clientId: string | null; action: string; body: Record<string, unknown> }): string {
  const { commandId: _commandId, eventId: _eventId, clientId: _clientId, action: _action, requireReceipt: _requireReceipt, ...args } = input.body;
  void _commandId; void _eventId; void _clientId; void _action; void _requireReceipt;
  return createHash("sha256")
    .update(canonicalJson({ eventId: input.eventId, actor: input.actor, clientId: input.clientId, action: input.action, args }))
    .digest("hex");
}

export type ReceiptResult =
  | { kind: "applied"; version: number; state: Record<string, unknown> }
  | { kind: "replayed"; version: number; state: Record<string, unknown> | null }
  | { kind: "conflict" }
  | { kind: "mismatch" }
  | { kind: "unavailable" }
  | { kind: "error" };

const MISSING_FUNCTION = new Set(["PGRST202", "42883", "PGRST205", "42P01"]);

export interface ApplyArgs {
  eventId: string;
  commandId: string;
  actor: string;
  clientId: string | null;
  action: string;
  payloadHash: string;
  expectedVersion: number;
  patch: Record<string, unknown>;
}

/** One atomic call: receipt + compare-and-swap. A missing function is "unavailable", never a silent fallback to a non-idempotent write that claims otherwise. */
export async function applyWithReceipt(client: SupabaseClient, a: ApplyArgs): Promise<ReceiptResult> {
  const { data, error } = await client.rpc("apply_live_command", {
    p_event_id: a.eventId,
    p_command_id: a.commandId,
    p_actor: a.actor,
    p_client: a.clientId,
    p_action: a.action,
    p_payload_hash: a.payloadHash,
    p_expected_version: a.expectedVersion,
    p_patch: a.patch,
  });
  if (error) return MISSING_FUNCTION.has(error.code ?? "") ? { kind: "unavailable" } : { kind: "error" };
  const r = data as { status?: unknown; version?: unknown; state?: unknown } | null;
  if (!r || typeof r.status !== "string") return { kind: "error" };
  if (r.status === "conflict") return { kind: "conflict" };
  if (r.status === "mismatch") return { kind: "mismatch" };
  if ((r.status === "applied" || r.status === "replayed") && typeof r.version === "number") {
    const state = r.state && typeof r.state === "object" ? (r.state as Record<string, unknown>) : null;
    if (r.status === "applied") return state ? { kind: "applied", version: r.version, state } : { kind: "error" };
    return { kind: "replayed", version: r.version, state };
  }
  return { kind: "error" };
}

export interface ReceiptView {
  commandId: string;
  actor: string;
  clientId: string | null;
  action: string;
  payloadHash: string;
  appliedVersion: number;
  at: string;
}

/** Read-only: is this command recorded for this event? */
export async function readReceipt(client: SupabaseClient, eventId: string, commandId: string): Promise<{ kind: "found"; receipt: ReceiptView } | { kind: "none" } | { kind: "unavailable" } | { kind: "error" }> {
  const { data, error } = await client
    .from("live_command_receipts")
    .select("command_id, actor, client_id, action, payload_hash, applied_version, created_at")
    .eq("event_id", eventId)
    .eq("command_id", commandId)
    .maybeSingle();
  if (error) return MISSING_FUNCTION.has(error.code ?? "") ? { kind: "unavailable" } : { kind: "error" };
  if (!data) return { kind: "none" };
  const d = data as { command_id: string; actor: string; client_id: string | null; action: string; payload_hash: string; applied_version: number; created_at: string };
  return { kind: "found", receipt: { commandId: d.command_id, actor: d.actor, clientId: d.client_id, action: d.action, payloadHash: d.payload_hash, appliedVersion: d.applied_version, at: d.created_at } };
}
