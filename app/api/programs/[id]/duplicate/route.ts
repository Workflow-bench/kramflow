import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { applyContactDelivery } from "@/lib/data/sessions";
import { lineageAvailable, recordLineage } from "@/lib/server/lineage";

// Inventory KF-015: duplicate a cue. The copy gets a NEW id and a lineage row pointing at the original; it is appended at
// the end of the same section (the same rule as adding a cue), never inserted over or beside anything. If the lineage
// cannot be recorded the copy is removed again and nothing is claimed: a duplicate without its source is not offered.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { eventId?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  const supabase = supabaseAdmin();

  if (!(await lineageAvailable(supabase))) {
    return NextResponse.json({ ok: false, code: "disabled", error: "Duplicating isn't switched on for this database yet. Nothing was copied." }, { status: 501 });
  }
  const { data: src, error: srcError } = await supabase.from("programs").select("*").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
  if (srcError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!src) return NextResponse.json({ ok: false, error: "That cue isn't part of this event." }, { status: 404 });
  await applyContactDelivery(supabase, auth.eventId, [src as { id: string; presenter_contact: string | null }], "include");

  const name = `${String(src.name).slice(0, 190)} (copy)`;
  const { data, error } = await supabase.rpc("insert_program_into_partition", {
    p_event_id: auth.eventId,
    p_session_id: src.session_id,
    p_partition_id: src.partition_id ?? null,
    p_section_label: src.section_label ?? null,
    p_type: src.type,
    p_name: name,
    p_description: src.description ?? null,
    p_presenter: src.presenter ?? null,
    p_presenter_requirement: src.presenter_requirement ?? null,
    p_presenter_contact: src.presenter_contact ?? null,
    p_duration: src.duration,
    p_start_time: src.start_time ?? null,
    p_end_time: src.end_time ?? null,
    p_audio_mics: src.audio_mics,
    p_audio_track: src.audio_track,
    p_video_sidescreen: src.video_sidescreen,
    p_backdrop: src.backdrop,
    p_video_ppt_needed: src.video_ppt_needed,
    p_hall_lights: src.hall_lights ?? null,
    p_stage_lights: src.stage_lights ?? null,
    p_camera_angle: src.camera_angle ?? null,
    p_props: src.props ?? null,
    p_curtains: src.curtains ?? null,
    p_remarks: src.remarks ?? null,
    // A copy is a draft until someone confirms it: it must not quietly become a second live cue.
    p_status: src.status === "confirmed" ? "draft" : src.status,
    p_color_tag: src.color_tag ?? null,
    p_auditorium_id: src.auditorium_id ?? null,
    p_time_is_computed: src.time_is_computed ?? false,
  });
  if (error) {
    // A source cue that still holds an old reference to another event's room is not copied (the copy would spread it); the database says so with KF001.
    if (error.code === "KF001") return NextResponse.json({ ok: false, code: "auditorium_not_in_event", error: "This cue refers to an auditorium of another event, so it can't be copied. Choose an auditorium of this event on the cue first." }, { status: 409 });
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const created = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
  if (!created?.id || created.id === src.id) {
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const lineage = await recordLineage(supabase, { eventId: auth.eventId, kind: "cue", id: created.id, sourceId: src.id as string, userId: auth.userId });
  if (!lineage.ok) {
    await supabase.from("programs").delete().eq("id", created.id).eq("event_id", auth.eventId);
    return NextResponse.json({ ok: false, error: "Couldn't record where the copy came from, so it was removed. Try again." }, { status: 500 });
  }
  await logActivityAs(supabase, auth.eventId, auth.userId, "programDuplicate", `Duplicated "${src.name}"`);
  return NextResponse.json({ ok: true, program: created, sourceId: src.id }, { status: 201 });
}
