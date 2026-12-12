import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { isUuid } from "@/lib/domain/auditoriums";

// GET: how many cues use this room and the first few of them (viewer and up), for the delete confirmation and the blocked-delete explanation. Read only. This is information for the person:
// the delete itself re-checks usage inside the database.
const PREVIEW = 8;
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireEventAccess(new URL(request.url).searchParams.get("eventId"), "viewer");
  if (auth instanceof NextResponse) return auth;
  if (!isUuid(id)) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
  const db = supabaseAdmin();
  const room = await db.from("auditoriums").select("id").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
  if (room.error) return NextResponse.json({ ok: false, error: "Couldn't read the room." }, { status: 503 });
  if (!room.data) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
  const rows = await db.from("programs").select("id, name, session_id, sort_order", { count: "exact" }).eq("auditorium_id", id).eq("event_id", auth.eventId).order("sort_order", { ascending: true }).limit(PREVIEW);
  if (rows.error || typeof rows.count !== "number") return NextResponse.json({ ok: false, error: "Couldn't read the cues that use this room." }, { status: 503 });
  const list = (rows.data ?? []) as Array<{ id: string; name: string; session_id: string | null }>;
  const sessionIds = [...new Set(list.map((c) => c.session_id).filter((x): x is string => !!x))];
  const labels = new Map<string, string>();
  if (sessionIds.length) {
    const ss = await db.from("sessions").select("id, day_label, session_label").in("id", sessionIds);
    for (const s of (ss.data ?? []) as Array<{ id: string; day_label: string | null; session_label: string | null }>) labels.set(s.id, [s.day_label, s.session_label].filter(Boolean).join(" · "));
  }
  return NextResponse.json({ ok: true, uses: rows.count, cues: list.map((c) => ({ id: c.id, name: c.name, session_id: c.session_id, show_label: c.session_id ? labels.get(c.session_id) ?? null : null })) });
}
