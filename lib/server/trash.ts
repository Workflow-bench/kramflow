import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { readAuthorizedContact } from "@/lib/server/contacts";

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
export type RestoreResult = { kind: "restored"; programId: string; placement: Placement } | { kind: "not_found" } | { kind: "session_gone" } | { kind: "room_deleted" } | { kind: "id_in_use" } | { kind: "disabled" } | { kind: "error"; stuck?: boolean };
export async function restoreFromTrash(client: SupabaseClient, a: { eventId: string; trashId: string; userId: string }): Promise<RestoreResult> {
  const t = await client.from("program_trash").select("*").eq("id", a.trashId).eq("event_id", a.eventId).is("restored_at", null).maybeSingle();
  if (t.error) return notEnabled(t.error) ? { kind: "disabled" } : { kind: "error" };
  if (!t.data) return { kind: "not_found" };
  const snap = { ...((t.data as Row).snapshot as Row) };
  const lastVersion = snap.version;
  if (typeof lastVersion !== "number" || !Number.isInteger(lastVersion) || lastVersion < 0) return { kind: "error" }; // a snapshot without its version cannot be fenced, so it is not restored. Version 0 (never edited) is a real version.
  const restoredVersion = lastVersion + 1;
  const sessionId = snap.session_id as string | undefined;
  if (sessionId) {
    const s = await client.from("sessions").select("id").eq("id", sessionId).eq("event_id", a.eventId).maybeSingle();
    if (s.error) return { kind: "error" };
    if (!s.data) return { kind: "session_gone" };
  }
  // Settings 03: a cue whose room was deleted since cannot be put back onto it. Say so BEFORE anything is claimed; the room is restored first, never silently cleared from the cue.
  const roomId = snap.auditorium_id as string | null | undefined;
  if (roomId) {
    const rm = await client.from("auditoriums").select("*").eq("id", roomId).maybeSingle();
    if (rm.error) return { kind: "error" };
    if (rm.data && (rm.data as Row).deleted_at) return { kind: "room_deleted" };
  }
  const exists = await client.from("programs").select("id").eq("id", snap.id as string).maybeSingle();
  if (exists.error) return { kind: "error" };
  if (exists.data) return { kind: "id_in_use" };
  const last = await client.from("programs").select("sort_order, partition_id").eq("event_id", a.eventId).eq("session_id", sessionId ?? "").order("sort_order", { ascending: false }).limit(1);
  if (last.error) return { kind: "error" };
  const tail = last.data?.[0] as { sort_order?: number; partition_id?: string | null } | undefined;
  const next = (tail?.sort_order ?? 0) + 1;
  // Sections are runs of neighbouring rows, so a cue given the end of the show but an EARLIER section would appear under a second, duplicate header. It keeps its section only when that section is where the show
  // ends now (or the show is empty and the section still exists); otherwise it is placed unsectioned at the end, and the caller says so.
  const wanted = (snap.partition_id as string | null | undefined) ?? null;
  let placement: Placement = "end_of_show";
  if (wanted) {
    if (tail) {
      if ((tail.partition_id ?? null) === wanted) placement = "original_section";
    } else {
      const part = await client.from("partitions").select("id").eq("id", wanted).eq("event_id", a.eventId).maybeSingle();
      if (part.error) return { kind: "error" };
      if (part.data) placement = "original_section";
    }
  }
  if (placement === "end_of_show") { snap.partition_id = null; snap.section_label = null; }
  // Claim the trash row FIRST so two people restoring at once cannot both succeed; the loser sees not_found.
  const claim = await client.from("program_trash").update({ restored_at: new Date().toISOString(), restored_by: a.userId }).eq("id", a.trashId).eq("event_id", a.eventId).is("restored_at", null).select("id");
  if (claim.error) return { kind: "error" };
  if (!claim.data || claim.data.length === 0) return { kind: "not_found" };
  // Keep the cue's identity AND its place in the version sequence (R1 F4): the restored row is one past the last version it had, so a form opened at ANY earlier version, before the
  // delete, can never match it again. Restarting at 1 would have let an obsolete version-1 form overwrite the restored cue. Versions only ever go up across delete/restore cycles.
  const ins = await client.from("programs").insert({ ...snap, sort_order: next, version: restoredVersion });
  if (ins.error) {
    // The insert is ONE statement: the row and the trigger that stores its presenter contact commit or fail together, so a failed insert leaves neither. The snapshot (with its contact) is never deleted by a
    // restore, so nothing is lost either way. Put the claim back so it can be tried again. If even that fails the entry stays claimed (its snapshot is still in the table): say so rather than pretend it can be retried.
    const back = await client.from("program_trash").update({ restored_at: null, restored_by: null }).eq("id", a.trashId).eq("event_id", a.eventId);
    if (back.error) return { kind: "error", stuck: true };
    // A cue with that identity appeared between the check and the insert (a second restore of the same cue, or a new cue): a conflict, not a failure. The snapshot stays restorable.
    return ins.error.code === "23505" ? { kind: "id_in_use" } : { kind: "error" };
  }
  return { kind: "restored", programId: snap.id as string, placement };
}

// KF-05 atomicity. Deleting a cue is three things: read its restricted contact, write the snapshot, delete the row. They must stand or fall together.
//  - Where the prepared function delete_program_to_trash exists, all three run in ONE database transaction: any failure rolls the others back, so there is no state with a snapshot but a live cue, a deleted cue
//    but no snapshot, or a contact lost.
//  - Where it does not (a database without the migration), the steps run in order and a failed delete REMOVES the snapshot it just wrote (by its exact id), so no orphan is left. If that cleanup itself fails
//    the answer says so (cleanup: "failed") instead of pretending nothing is left behind.
export type DeleteToTrash =
  | { kind: "deleted"; restorable: boolean; atomic: boolean }
  | { kind: "not_found" }
  | { kind: "contact_unreadable" }
  | { kind: "error"; cleanup: "none" | "removed" | "failed" };

export async function deleteCueToTrash(client: SupabaseClient, a: { eventId: string; programId: string; userId: string; userName: string }): Promise<DeleteToTrash> {
  const viaFn = await client.rpc("delete_program_to_trash", { p_id: a.programId, p_event_id: a.eventId, p_user: a.userId, p_user_name: a.userName.slice(0, 120) });
  if (!viaFn.error) {
    const status = (viaFn.data as { status?: string } | null)?.status;
    if (status === "ok") return { kind: "deleted", restorable: true, atomic: true };
    if (status === "not_found") return { kind: "not_found" };
    return { kind: "error", cleanup: "none" };
  }
  if (!missingFunction(viaFn.error) && !notEnabled(viaFn.error)) return { kind: "error", cleanup: "none" }; // the transaction rolled back as one: nothing changed
  // Fallback: the function is not installed.
  const found = await client.from("programs").select("*").eq("id", a.programId).eq("event_id", a.eventId).maybeSingle();
  if (found.error) return { kind: "error", cleanup: "none" };
  const existing = found.data as Row | null;
  let trashId: string | null = null;
  let snap: "saved" | "disabled" | "failed" = "disabled";
  if (existing) {
    const read = await readAuthorizedContact(client, a.eventId, a.programId, existing.presenter_contact as string | null | undefined);
    if (!read.ok) return { kind: "contact_unreadable" };
    trashId = crypto.randomUUID();
    snap = await snapshotToTrash(client, { eventId: a.eventId, row: existing, userId: a.userId, userName: a.userName, presenterContact: read.value, trashId });
  }
  const del = await client.rpc("delete_program", { p_id: a.programId, p_event_id: a.eventId });
  if (del.error) {
    let cleanup: "none" | "removed" | "failed" = "none";
    if (snap === "saved" && trashId) {
      const gone = await client.from("program_trash").delete().eq("id", trashId).eq("event_id", a.eventId).select("id");
      cleanup = gone.error || !gone.data?.length ? "failed" : "removed";
    }
    return { kind: "error", cleanup };
  }
  return { kind: "deleted", restorable: snap === "saved", atomic: false };
}
