import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { searchEvent, type DeletedCue, type EventCue } from "@/lib/event-search";

// GET ?q=&archived=1&cancelled=1&deleted=1 : search the CURRENT event first (KF-074). Reads columns that exclude presenter contacts, so a contact can
// never be searched, matched or shown here. scope=organization is a separate, explicit request and is not available until an organization scope exists.
const COLS = "id, session_id, sort_order, name, presenter, presenter_requirement, description, remarks, props, camera_angle, hall_lights, stage_lights, status, partition_id";
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const u = new URL(request.url).searchParams;
  if (u.get("scope") === "organization") return NextResponse.json({ ok: true, scope: "organization", enabled: false, hits: [], note: "Searching across the whole organization isn't available yet. This event is searched first, and that is all that is searched." });
  const q = (u.get("q") ?? "").slice(0, 200);
  const db = supabaseAdmin();
  const [progs, shows, parts] = await Promise.all([
    db.from("programs").select(COLS).eq("event_id", auth.eventId),
    db.from("sessions").select("id, day_label, session_label, archived_at, cancelled_at").eq("event_id", auth.eventId),
    db.from("partitions").select("id, label").eq("event_id", auth.eventId),
  ]);
  if (progs.error || shows.error || parts.error) return NextResponse.json({ ok: false, error: "Couldn't search this event." }, { status: 503 });
  let deleted: DeletedCue[] = [];
  if (auth.role !== "viewer" && u.get("deleted") === "1") {
    const t = await db.from("program_trash").select("id, session_id, snapshot").eq("event_id", auth.eventId).is("restored_at", null);
    if (t.error && !notEnabled(t.error)) return NextResponse.json({ ok: false, error: "Couldn't search deleted cues." }, { status: 503 });
    deleted = ((t.data ?? []) as { id: string; session_id: string | null; snapshot: Record<string, unknown> }[]).map((r) => ({ id: String(r.snapshot.id), trashId: r.id, sessionId: r.session_id, sort_order: Number(r.snapshot.sort_order ?? 0), name: String(r.snapshot.name ?? ""), presenter: (r.snapshot.presenter as string | null) ?? null, presenter_requirement: (r.snapshot.presenter_requirement as string | null) ?? null, description: (r.snapshot.description as string | null) ?? null, remarks: (r.snapshot.remarks as string | null) ?? null, props: (r.snapshot.props as string | null) ?? null, camera_angle: (r.snapshot.camera_angle as string | null) ?? null, hall_lights: (r.snapshot.hall_lights as string | null) ?? null, stage_lights: (r.snapshot.stage_lights as string | null) ?? null, status: String(r.snapshot.status ?? "confirmed"), partition_id: (r.snapshot.partition_id as string | null) ?? null }));
  }
  const cues: EventCue[] = ((progs.data ?? []) as (Omit<EventCue, "sessionId"> & { session_id: string })[]).map((p) => ({ ...p, sessionId: p.session_id }));
  const result = searchEvent({
    cues,
    shows: ((shows.data ?? []) as { id: string; day_label: string; session_label: string; archived_at: string | null; cancelled_at: string | null }[]).map((s) => ({ id: s.id, label: `${s.day_label} ${s.session_label}`.trim(), archivedAt: s.archived_at, cancelledAt: s.cancelled_at })),
    deleted,
    sectionLabels: new Map(((parts.data ?? []) as { id: string; label: string }[]).map((p) => [p.id, p.label])),
    query: q,
    include: { archived: u.get("archived") === "1", cancelled: u.get("cancelled") === "1", deleted: u.get("deleted") === "1" && auth.role !== "viewer" },
  });
  return NextResponse.json({ ok: true, scope: "event", ...result });
}
