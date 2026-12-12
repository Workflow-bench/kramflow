import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingColumn } from "@/lib/server/db-errors";

// Inventory KF-118 / KF-021: ONE versioned write for a cue, used by ordinary saves, the merge path and cancel / reinstate.
// The update matches the version the caller READ (`.eq("version", n)`) and stores n + 1 in the same statement, so a write
// based on stale data matches no row instead of overwriting. Whether the database really enforces this is the database's
// job: tests here use a model of the check and prove the CALLER's contract, not Postgres.
//
// Status and cancellation metadata move together: any write that leaves the status something other than "cut" also clears
// cancelled_at / cancel_reason (a cue that is no longer cancelled must not keep a cancellation reason). Before the prepared
// migration those columns do not exist; then the same write is retried once without them, which is exactly right because
// no cancellation metadata can exist yet.

export type CasResult =
  | { kind: "ok"; row: Record<string, unknown> }
  | { kind: "stale" } // no row matched id + event + version: someone else wrote, or the cue is gone
  | { kind: "error"; error: { code?: string; message?: string } };

export async function casUpdateProgram(
  client: SupabaseClient,
  o: { id: string; eventId: string; version: number; patch: Record<string, unknown> }
): Promise<CasResult> {
  const statusWritten = typeof o.patch.status === "string";
  const clears = statusWritten && o.patch.status !== "cut" && !("cancelled_at" in o.patch);
  const run = async (withMetadata: boolean) =>
    client
      .from("programs")
      .update({ ...o.patch, ...(withMetadata && clears ? { cancelled_at: null, cancel_reason: null } : {}), updated_at: new Date().toISOString(), version: o.version + 1 })
      .eq("id", o.id)
      .eq("event_id", o.eventId)
      .eq("version", o.version)
      .select();
  let res = await run(true);
  if (res.error && clears && missingColumn(res.error)) res = await run(false);
  if (res.error) return { kind: "error", error: res.error };
  const data = res.data as Record<string, unknown>[] | null;
  if (!data || data.length === 0) return { kind: "stale" };
  return { kind: "ok", row: data[0] };
}
