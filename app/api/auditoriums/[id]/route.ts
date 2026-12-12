import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { canonicalName, isUuid, nameProblem, parseAuditoriumRow } from "@/lib/domain/auditoriums";

// PATCH: rename ONE room (editor and up). Only the name changes: the room's id, its event and every cue's reference to it stay exactly as they are. The write must say which version of the
// room it was made from (`expected_version`) and is ONE conditional UPDATE on it (...WHERE id AND event_id AND version = expected), so a stale rename changes nothing and gets a 409 with the
// room as it is now. A database without the prepared `version` column says renaming is not enabled yet instead of guessing.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  const { eventId, name, expected_version: expected } = body;
  const auth = await requireEventAccess(typeof eventId === "string" ? eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  if (!isUuid(id)) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
  const problem = typeof name === "string" ? nameProblem(name) : "Give the room a name.";
  if (problem) return NextResponse.json({ ok: false, error: problem, errors: { name: problem } }, { status: 400 });
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which version of the room this change was made from. Nothing was saved." }, { status: 400 });

  const db = supabaseAdmin();
  const cur = await db.from("auditoriums").select("*").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
  if (cur.error) return NextResponse.json({ ok: false, error: "Couldn't read the room. Nothing was saved." }, { status: 503 });
  if (!cur.data) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
  if ((cur.data as { deleted_at?: unknown }).deleted_at) return NextResponse.json({ ok: false, code: "auditorium_deleted", error: "This room was deleted. Restore it in Settings, Auditoriums, then rename it. Nothing was saved.", current: parseAuditoriumRow(cur.data, auth.eventId) ?? undefined }, { status: 409 });
  if (!("version" in (cur.data as Record<string, unknown>))) return NextResponse.json({ ok: false, code: "disabled", error: "Renaming rooms isn't enabled on this database yet. Nothing was saved." }, { status: 501 });

  const upd = await db.from("auditoriums").update({ name: canonicalName(name as string), version: expected + 1 }).eq("id", id).eq("event_id", auth.eventId).eq("version", expected).select("*");
  if (upd.error) {
    if (upd.error.code === "KF004") return NextResponse.json({ ok: false, code: "auditorium_deleted", error: "This room was deleted. Restore it in Settings, Auditoriums, then rename it. Nothing was saved." }, { status: 409 });
    console.error(upd.error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const row = (upd.data ?? [])[0];
  if (!row) {
    const now = await db.from("auditoriums").select("*").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
    if (now.error) return NextResponse.json({ ok: false, error: "Couldn't confirm the current room. Nothing was saved." }, { status: 503 });
    if (!now.data) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
    const current = parseAuditoriumRow(now.data, auth.eventId);
    return NextResponse.json({ ok: false, code: "auditorium_conflict", error: "This room was renamed somewhere else since you opened it. Nothing was saved.", current: current ?? undefined }, { status: 409 });
  }
  return NextResponse.json({ ok: true, auditorium: row });
}
