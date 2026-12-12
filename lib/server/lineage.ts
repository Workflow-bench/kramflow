import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lineageFor } from "@/lib/domain/ids";
import { notEnabled } from "./db-errors";

// Inventory KF-015: a duplicate is a NEW record with its own id, and the table says where it came from. The table is
// part of the prepared migration; without it duplicating is refused (it would silently lose the lineage).

export type LineageKind = "cue" | "section" | "show";

export async function lineageAvailable(client: SupabaseClient): Promise<boolean> {
  const { error } = await client.from("record_lineage").select("id").limit(1);
  return !notEnabled(error);
}

export async function recordLineage(client: SupabaseClient, input: { eventId: string; kind: LineageKind; id: string; sourceId: string; userId: string | null }): Promise<{ ok: true } | { ok: false; reason: "disabled" | "error" }> {
  let l;
  try {
    l = lineageFor(input.kind, input.sourceId, input.id); // refuses a copy that reuses the source id
  } catch {
    return { ok: false, reason: "error" };
  }
  const { error } = await client.from("record_lineage").insert({ kind: l.kind, id: l.id, source_id: l.sourceId, event_id: input.eventId, created_by_user_id: input.userId });
  if (!error) return { ok: true };
  if (error.code === "23505") return { ok: true }; // the same lineage row already exists: a repeat, not a conflict
  return { ok: false, reason: notEnabled(error) ? "disabled" : "error" };
}

/** Where a record came from, and what has been copied from it. */
export async function lineageOf(client: SupabaseClient, eventId: string, kind: LineageKind, id: string): Promise<{ sourceId: string | null; copies: string[] }> {
  const [own, kids] = await Promise.all([
    client.from("record_lineage").select("source_id").eq("event_id", eventId).eq("kind", kind).eq("id", id).maybeSingle(),
    client.from("record_lineage").select("id").eq("event_id", eventId).eq("kind", kind).eq("source_id", id),
  ]);
  return { sourceId: (own.data as { source_id: string } | null)?.source_id ?? null, copies: ((kids.data as { id: string }[] | null) ?? []).map((r) => r.id) };
}
