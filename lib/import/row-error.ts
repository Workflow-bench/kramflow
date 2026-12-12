// KF-084: an import problem names its row, its field and the reason. Shared by the file and AI previews.
// (The CSV/paste path already names the field through its own mapping panel.)

const LABELS: Record<string, string> = {
  sort_order: "Order", session_id: "Session", section_label: "Section", partition_id: "Section", type: "Type", name: "Name",
  description: "Description", presenter: "Presenter", presenter_requirement: "Presenter requirement", presenter_contact: "Presenter contact",
  duration: "Duration", start_time: "Start time", end_time: "End time", audio_mics: "Mics", audio_track: "Audio track",
  video_sidescreen: "Side screen", backdrop: "Backdrop", video_ppt_needed: "Slides needed", hall_lights: "Hall lights",
  stage_lights: "Stage lights", camera_angle: "Camera angle", props: "Props", curtains: "Curtains", remarks: "Remarks", status: "Status", color_tag: "Colour tag",
};
export const fieldLabel = (key: string) => LABELS[key] ?? key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export interface RowErrorLike { index: number; name: string; errors: string[]; fields?: string[] }

/** "Row 5 (Opening): Start time: Invalid time". `fields` is parallel to `errors` when the server supplied it. */
export function describeRowError(e: RowErrorLike): string {
  const parts = e.errors.map((m, i) => { const f = e.fields?.[i]; return f ? `${fieldLabel(f)}: ${m}` : m; });
  return `Row ${e.index + 1} (${e.name || "untitled"}): ${parts.join("; ")}`;
}
