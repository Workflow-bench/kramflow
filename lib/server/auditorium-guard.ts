import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

/** A cue may only reference a room of ITS OWN event; null is the explicit "No auditorium". Returns a refusal response, or null when fine. The database enforces the same rule underneath (KF001). */
export async function auditoriumRefusal(client: SupabaseClient, eventId: string, auditoriumId: string | null | undefined): Promise<NextResponse | null> {
  if (auditoriumId === undefined || auditoriumId === null) return null;
  // `*` so a database without the delete lifecycle (no deleted_at column) still answers; a deleted room is not a room a cue may be given.
  const r = await client.from("auditoriums").select("*").eq("id", auditoriumId).eq("event_id", eventId).maybeSingle();
  if (r.error) return NextResponse.json({ ok: false, error: "Couldn't check the auditorium. Nothing was saved." }, { status: 503 });
  if (r.data && (r.data as { deleted_at?: unknown }).deleted_at) return auditoriumViolationResponse({ code: "KF003" });
  if (!r.data) return NextResponse.json({ ok: false, code: "auditorium_not_in_event", error: "That auditorium isn't part of this event. Choose one from this event's list, or No auditorium. Nothing was saved." }, { status: 400 });
  return null;
}
/** The database's own refusal (trigger error KF001) as the same definite answer. */
export const isAuditoriumViolation = (e: { code?: string; message?: string } | null | undefined) => !!e && (e.code === "KF001" || e.code === "KF003" || /auditorium is not part of this event|auditorium is deleted/i.test(e.message ?? ""));
/** The refusal for the database's own answer: KF001 (another event's room) or KF003 (a deleted room). With no argument it is the KF001 answer, as before. */
export const auditoriumViolationResponse = (e?: { code?: string; message?: string } | null) =>
  e && (e.code === "KF003" || /auditorium is deleted/i.test(e.message ?? ""))
    ? NextResponse.json({ ok: false, code: "auditorium_deleted", error: "That auditorium was deleted. Choose another room, or restore it in Settings, Auditoriums. Nothing was saved." }, { status: 409 })
    : NextResponse.json({ ok: false, code: "auditorium_not_in_event", error: "That auditorium isn't part of this event. Nothing was saved." }, { status: 400 });
