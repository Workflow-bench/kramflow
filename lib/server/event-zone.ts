import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
/** The event's own time zone, or null (then calendar text says UTC). A failed read is null too: it is only wording. */
export async function getEventZone(client: SupabaseClient, eventId: string): Promise<string | null> {
  const r = await client.from("events").select("timezone").eq("id", eventId).maybeSingle();
  return r.error ? null : ((r.data as { timezone?: string | null } | null)?.timezone ?? null);
}
