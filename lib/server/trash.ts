import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";

// Deleted-cue recovery (KF-064, 122). Prepared migration 20261102090000_p2_editorial.sql; UNAPPLIED. The snapshot is the row as it was; restoring
// puts it back as an EDITORIAL cue at the end of its show with the NEXT version after the one it had (monotonic, so no earlier form can match it). It never replays anything that happened live (a cue that went on
// air stays recorded as having gone on air).
//
// KF-05. (1) A cue that was never edited has version 0, which is a real version: it is restorable (the next version is 1). Only a snapshot with NO usable version is refused.
// (2) The presenter contact lives in the restricted program_contacts table and is erased with the cue, so it is written INTO the snapshot at delete time (the trash table is readable by editors only, the same
// audience as program_contacts) and goes back through the same trigger on restore. Nothing else reads it: the trash list returns names only. (3) Placement is explicit, never silent: the cue returns to its own
// section only when that section is where the show now ends; otherwise it is placed at the end of the show with no section, and the answer says which happened.
type Row = Record<string, unknown>;
export interface TrashEntry { id: string; programId: string; name: string; sessionId: string | null; deletedByName: string | null; deletedAt: string }

export async function snapshotToTrash(client: SupabaseClient, a: { eventId: string; row: Row; userId: string; userName: string; presenterContact?: string | null; trashId?: string }): Promise<"saved" | "disabled" | "failed"> {
  // The row's own presenter_contact is null once the restricted table exists; the authorized read is passed in and kept in the snapshot so a restore can put it back.
  const snapshot = a.presenterContact && a.presenterContact.trim() ? { ...a.row, presenter_contact: a.presenterContact } : a.row;
  const { error } = await client.from("program_trash").insert({ id: a.trashId ?? crypto.randomUUID(), event_id: a.eventId, program_id: a.row.id, session_id: (a.row.session_id as string | null) ?? null, snapshot, deleted_by: a.userId, deleted_by_name: a.userName.slice(0, 120) });
  if (!error) return "saved";
  return notEnabled(error) ? "disabled" : "failed";
}

export type TrashList = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; entries: TrashEntry[] };
export async function listTrash(client: SupabaseClient, eventId: string): Promise<TrashList> {
  const { data, error } = await client.from("program_trash").select("id, program_id, session_id, snapshot, deleted_by_name, deleted_at, restored_at").eq("event_id", eventId).is("restored_at", null).order("deleted_at", { ascending: false }).limit(100);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  return { enabled: true, ok: true, entries: ((data ?? []) as Row[]).map((r) => ({ id: r.id as string, programId: r.program_id as string, name: String((r.snapshot as Row | null)?.name ?? "Untitled cue"), sessionId: (r.session_id as string | null) ?? null, deletedByName: (r.deleted_by_name as string | null) ?? null, deletedAt: r.deleted_at as string })) };
}

export type Placement = "original_section" | "end_of_show";
export type RestoreResult =
  | { kind: "restored"; programId: string; placement: Placement }
  | { kind: "not_found" } | { kind: "session_gone" } | { kind: "room_deleted" } | { kind: "id_in_use" }
  | { kind: "migration_required" }
  | { kind: "error" };

// KF-05 atomicity, restore. Restoring a cue is several things: claim the snapshot, put the cue back, put its restricted contact back, and (where it fits) keep its section. They run in ONE database transaction,
// inside restore_program_from_trash: any failure, including one while the contact is being restored, rolls every step back, so the snapshot stays unclaimed and recoverable and no cue or contact is left behind.
// There is NO multi-request fallback. Where the function is not installed the restore FAILS CLOSED with migration_required and changes nothing: a sequence of separate requests cannot survive a crash, a lost
// connection or a concurrent request between its steps, so it is not offered as a substitute.
const PLACEMENTS = new Set<string>(["original_section", "end_of_show"]);
export async function restoreFromTrash(client: SupabaseClient, a: { eventId: string; trashId: string; userId: string }): Promise<RestoreResult> {
  const r = await client.rpc("restore_program_from_trash", { p_trash_id: a.trashId, p_event_id: a.eventId, p_user: a.userId });
  if (r.error) return missingFunction(r.error) || notEnabled(r.error) ? { kind: "migration_required" } : { kind: "error" }; // the transaction rolled back as one
  const out = r.data as { status?: string; program_id?: string; placement?: string } | null;
  switch (out?.status) {
    case "restored":
      return typeof out.program_id === "string" && typeof out.placement === "string" && PLACEMENTS.has(out.placement) ? { kind: "restored", programId: out.program_id, placement: out.placement as Placement } : { kind: "error" };
    case "not_found": return { kind: "not_found" };
    case "session_gone": return { kind: "session_gone" };
    case "room_deleted": return { kind: "room_deleted" };
    case "id_in_use": return { kind: "id_in_use" };
    default: return { kind: "error" }; // includes invalid_snapshot: a snapshot without a usable version cannot be fenced, so it is not restored
  }
}

// KF-05 atomicity, delete. Deleting a cue is three things: read its restricted contact, write the snapshot, delete the row. delete_program_to_trash runs all three in ONE database transaction: any failure rolls the
// others back, so there is no state with a snapshot but a live cue, a deleted cue but no snapshot, or a contact lost. There is NO multi-request fallback: where the function is not installed the delete FAILS CLOSED with
// migration_required and nothing is deleted (a compensating cleanup after a failed step cannot protect against a crash, a lost connection or a concurrent request between the steps).
export type DeleteToTrash =
  | { kind: "deleted" }
  | { kind: "not_found" }
  | { kind: "migration_required" }
  | { kind: "error" };

export async function deleteCueToTrash(client: SupabaseClient, a: { eventId: string; programId: string; userId: string; userName: string }): Promise<DeleteToTrash> {
  const r = await client.rpc("delete_program_to_trash", { p_id: a.programId, p_event_id: a.eventId, p_user: a.userId, p_user_name: a.userName.slice(0, 120) });
  if (r.error) return missingFunction(r.error) || notEnabled(r.error) ? { kind: "migration_required" } : { kind: "error" }; // the transaction rolled back as one: nothing changed
  const status = (r.data as { status?: string } | null)?.status;
  if (status === "ok") return { kind: "deleted" };
  if (status === "not_found") return { kind: "not_found" };
  return { kind: "error" };
}
