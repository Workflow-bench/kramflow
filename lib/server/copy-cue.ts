import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordLineage } from "@/lib/server/lineage";

type Row = Record<string, unknown>;
/** Insert one copy of `src` at the end of a target show/section through the same RPC the Add cue form uses. A copy is a draft until someone confirms it. */
export async function copyCueInto(client: SupabaseClient, a: { eventId: string; userId: string; src: Row; sessionId: string; partitionId: string | null; sectionLabel?: string | null; nameSuffix?: string }): Promise<{ ok: true; id: string } | { ok: false }> {
  const s = a.src;
  const { data, error } = await client.rpc("insert_program_into_partition", {
    p_event_id: a.eventId, p_session_id: a.sessionId, p_partition_id: a.partitionId, p_section_label: a.sectionLabel ?? null, p_type: s.type,
    p_name: `${String(s.name).slice(0, 190)}${a.nameSuffix ?? ""}`, p_description: s.description ?? null, p_presenter: s.presenter ?? null, p_presenter_requirement: s.presenter_requirement ?? null,
    p_presenter_contact: s.presenter_contact ?? null, p_duration: s.duration, p_start_time: s.start_time ?? null, p_end_time: s.end_time ?? null,
    p_audio_mics: s.audio_mics, p_audio_track: s.audio_track, p_video_sidescreen: s.video_sidescreen, p_backdrop: s.backdrop, p_video_ppt_needed: s.video_ppt_needed,
    p_hall_lights: s.hall_lights ?? null, p_stage_lights: s.stage_lights ?? null, p_camera_angle: s.camera_angle ?? null, p_props: s.props ?? null, p_curtains: s.curtains ?? null, p_remarks: s.remarks ?? null,
    p_status: s.status === "confirmed" ? "draft" : s.status, p_color_tag: s.color_tag ?? null, p_auditorium_id: s.auditorium_id ?? null, p_time_is_computed: s.time_is_computed ?? false,
  });
  if (error) return { ok: false };
  const created = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
  if (!created?.id || created.id === s.id) return { ok: false };
  const lineage = await recordLineage(client, { eventId: a.eventId, kind: "cue", id: created.id, sourceId: s.id as string, userId: a.userId });
  if (!lineage.ok) {
    await client.from("programs").delete().eq("id", created.id).eq("event_id", a.eventId); // a copy without its source is not kept
    return { ok: false };
  }
  return { ok: true, id: created.id };
}
