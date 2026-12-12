import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";

// Attributed, append-only object history (KF-122, 064). Prepared migration 20261102090000_p2_editorial.sql; UNAPPLIED. Recording is best effort and
// never blocks the edit it describes; reading says plainly when history is not enabled. It records EDITORIAL changes only: a history row is never
// an instruction to undo a physical live action.
export type ObjectKind = "cue" | "section" | "show" | "requirement" | "assignment" | "issue" | "proposal" | "task" | "record";
export interface HistoryEntry { id: string; objectKind: ObjectKind; objectId: string; action: string; actorName: string; reason: string | null; summary: string; at: string }

export async function appendHistory(client: SupabaseClient, e: { eventId: string; kind: ObjectKind; objectId: string; action: string; actorId: string | null; actorName: string; summary: string; reason?: string | null; before?: unknown; after?: unknown }): Promise<"recorded" | "disabled" | "failed"> {
  const { error } = await client.from("object_history").insert({ id: crypto.randomUUID(), event_id: e.eventId, object_kind: e.kind, object_id: e.objectId, action: e.action.slice(0, 60), actor_user_id: e.actorId, actor_name: (e.actorName || "Someone").slice(0, 120), reason: e.reason ? e.reason.slice(0, 500) : null, summary: e.summary.slice(0, 500), before: e.before ?? null, after: e.after ?? null });
  if (!error) return "recorded";
  return notEnabled(error) ? "disabled" : "failed";
}

export type HistoryList = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; entries: HistoryEntry[] };
export async function listHistory(client: SupabaseClient, eventId: string, o: { kind?: ObjectKind; objectId?: string; limit?: number } = {}): Promise<HistoryList> {
  let q = client.from("object_history").select("id, object_kind, object_id, action, actor_name, reason, summary, at").eq("event_id", eventId);
  if (o.kind) q = q.eq("object_kind", o.kind);
  if (o.objectId) q = q.eq("object_id", o.objectId);
  const { data, error } = await q.order("at", { ascending: false }).limit(Math.min(Math.max(o.limit ?? 50, 1), 200));
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  return { enabled: true, ok: true, entries: ((data ?? []) as Record<string, unknown>[]).map((r) => ({ id: r.id as string, objectKind: r.object_kind as ObjectKind, objectId: r.object_id as string, action: r.action as string, actorName: r.actor_name as string, reason: (r.reason as string | null) ?? null, summary: r.summary as string, at: r.at as string })) };
}
