import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";

// Deleted-cue recovery (KF-064, 122). Prepared migration 20261102090000_p2_editorial.sql; UNAPPLIED. The snapshot is the row as it was; restoring
// puts it back as an EDITORIAL cue at the end of its show with the NEXT version after the one it had (monotonic, so no earlier form can match it). It never replays anything that happened live (a cue that went on
// air stays recorded as having gone on air).
type Row = Record<string, unknown>;
export interface TrashEntry { id: string; programId: string; name: string; sessionId: string | null; deletedByName: string | null; deletedAt: string }

export async function snapshotToTrash(client: SupabaseClient, a: { eventId: string; row: Row; userId: string; userName: string }): Promise<"saved" | "disabled" | "failed"> {
  const { error } = await client.from("program_trash").insert({ id: crypto.randomUUID(), event_id: a.eventId, program_id: a.row.id, session_id: (a.row.session_id as string | null) ?? null, snapshot: a.row, deleted_by: a.userId, deleted_by_name: a.userName.slice(0, 120) });
  if (!error) return "saved";
  return notEnabled(error) ? "disabled" : "failed";
}

export type TrashList = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; entries: TrashEntry[] };
export async function listTrash(client: SupabaseClient, eventId: string): Promise<TrashList> {
  const { data, error } = await client.from("program_trash").select("id, program_id, session_id, snapshot, deleted_by_name, deleted_at, restored_at").eq("event_id", eventId).is("restored_at", null).order("deleted_at", { ascending: false }).limit(100);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  return { enabled: true, ok: true, entries: ((data ?? []) as Row[]).map((r) => ({ id: r.id as string, programId: r.program_id as string, name: String((r.snapshot as Row | null)?.name ?? "Untitled cue"), sessionId: (r.session_id as string | null) ?? null, deletedByName: (r.deleted_by_name as string | null) ?? null, deletedAt: r.deleted_at as string })) };
}

export type RestoreResult = { kind: "restored"; programId: string } | { kind: "not_found" } | { kind: "session_gone" } | { kind: "room_deleted" } | { kind: "id_in_use" } | { kind: "disabled" } | { kind: "error"; stuck?: boolean };
export async function restoreFromTrash(client: SupabaseClient, a: { eventId: string; trashId: string; userId: string }): Promise<RestoreResult> {
  const t = await client.from("program_trash").select("*").eq("id", a.trashId).eq("event_id", a.eventId).is("restored_at", null).maybeSingle();
  if (t.error) return notEnabled(t.error) ? { kind: "disabled" } : { kind: "error" };
  if (!t.data) return { kind: "not_found" };
  const snap = { ...((t.data as Row).snapshot as Row) };
  const lastVersion = snap.version;
  if (typeof lastVersion !== "number" || !Number.isInteger(lastVersion) || lastVersion < 1) return { kind: "error" }; // a snapshot without its version cannot be fenced, so it is not restored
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
  const last = await client.from("programs").select("sort_order").eq("event_id", a.eventId).eq("session_id", sessionId ?? "").order("sort_order", { ascending: false }).limit(1);
  if (last.error) return { kind: "error" };
  const next = ((last.data?.[0] as { sort_order?: number } | undefined)?.sort_order ?? 0) + 1;
  // Claim the trash row FIRST so two people restoring at once cannot both succeed; the loser sees not_found.
  const claim = await client.from("program_trash").update({ restored_at: new Date().toISOString(), restored_by: a.userId }).eq("id", a.trashId).eq("event_id", a.eventId).is("restored_at", null).select("id");
  if (claim.error) return { kind: "error" };
  if (!claim.data || claim.data.length === 0) return { kind: "not_found" };
  // Keep the cue's identity AND its place in the version sequence (R1 F4): the restored row is one past the last version it had, so a form opened at ANY earlier version, before the
  // delete, can never match it again. Restarting at 1 would have let an obsolete version-1 form overwrite the restored cue. Versions only ever go up across delete/restore cycles.
  const ins = await client.from("programs").insert({ ...snap, sort_order: next, version: restoredVersion });
  if (ins.error) {
    // Put the claim back so it can be tried again. If even that fails the entry stays claimed: say so rather than pretend it can be retried.
    const back = await client.from("program_trash").update({ restored_at: null, restored_by: null }).eq("id", a.trashId);
    return back.error ? { kind: "error", stuck: true } : { kind: "error" };
  }
  return { kind: "restored", programId: snap.id as string };
}
