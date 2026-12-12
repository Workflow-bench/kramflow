import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";
import { diffTemplates, localValues, previewUpdate, snapshotOf, TCUE_COLUMN, TEMPLATE_SCHEMA, type TCue, type TemplateSnapshot, type UpdatePreview } from "@/lib/domain/templates";
import { createSection } from "@/lib/server/partitions";
import { casUpdateProgram } from "@/lib/server/program-write";
import type { Session } from "@/lib/types";

// Templates (KF-151..154), server half. Prepared migration 20261105090000_p2_templates.sql; UNAPPLIED. Without it everything says "not enabled".
type Row = Record<string, unknown>;
export interface TemplateRow { id: string; name: string; version: number; notes: string | null; createdByName: string | null; createdAt: string; cueCount: number }

export type Listed = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; templates: TemplateRow[] };
/** The newest version of each template name. */
export async function listTemplates(client: SupabaseClient, eventId: string): Promise<Listed> {
  const { data, error } = await client.from("plan_templates").select("id, name, version, notes, created_by_name, created_at, snapshot").eq("event_id", eventId).order("version", { ascending: false }).limit(500);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  const seen = new Set<string>();
  const templates: TemplateRow[] = [];
  for (const r of (data ?? []) as Row[]) {
    const name = r.name as string;
    if (seen.has(name)) continue;
    seen.add(name);
    templates.push({ id: r.id as string, name, version: r.version as number, notes: (r.notes as string | null) ?? null, createdByName: (r.created_by_name as string | null) ?? null, createdAt: r.created_at as string, cueCount: ((r.snapshot as TemplateSnapshot | null)?.cues ?? []).length });
  }
  return { enabled: true, ok: true, templates: templates.sort((a, b) => a.name.localeCompare(b.name)) };
}

export async function getVersion(client: SupabaseClient, eventId: string, name: string, version?: number): Promise<{ ok: true; row: { id: string; name: string; version: number; snapshot: TemplateSnapshot } | null } | { ok: false; disabled: boolean }> {
  let q = client.from("plan_templates").select("id, name, version, snapshot").eq("event_id", eventId).eq("name", name);
  q = version ? q.eq("version", version) : q;
  const { data, error } = await q.order("version", { ascending: false }).limit(1);
  if (error) return { ok: false, disabled: notEnabled(error) };
  const r = (data ?? [])[0] as Row | undefined;
  return { ok: true, row: r ? { id: r.id as string, name: r.name as string, version: r.version as number, snapshot: r.snapshot as TemplateSnapshot } : null };
}

export type SaveResult = { kind: "saved"; name: string; version: number; cueCount: number } | { kind: "empty" } | { kind: "disabled" } | { kind: "conflict" } | { kind: "error" };
/** Save a show (or one section) as the next version of a template. Cues that came from this template keep their keys, so versions can be compared. */
export async function saveTemplate(client: SupabaseClient, a: { eventId: string; session: Session; sectionId?: string | null; name: string; notes?: string | null; userId: string; userName: string }): Promise<SaveResult> {
  const use = await client.from("template_uses").select("template_name, key_map").eq("event_id", a.eventId).eq("session_id", a.session.id).maybeSingle();
  const map = !use.error && use.data && (use.data as Row).template_name === a.name ? ((use.data as Row).key_map as Record<string, string>) : {};
  const byCue = new Map(Object.entries(map).map(([k, cueId]) => [cueId, k]));
  const snap = snapshotOf(a.session, { sectionId: a.sectionId ?? null, keyOf: (id) => byCue.get(id) });
  if (snap.cues.length === 0) return { kind: "empty" };
  const latest = await getVersion(client, a.eventId, a.name);
  if (!latest.ok) return latest.disabled ? { kind: "disabled" } : { kind: "error" };
  const version = (latest.row?.version ?? 0) + 1;
  const ins = await client.from("plan_templates").insert({ id: crypto.randomUUID(), event_id: a.eventId, name: a.name, version, snapshot: snap, notes: a.notes ?? null, created_by: a.userId, created_by_name: a.userName.slice(0, 120) });
  if (ins.error) return ins.error.code === "23505" ? { kind: "conflict" } : notEnabled(ins.error) ? { kind: "disabled" } : { kind: "error" };
  return { kind: "saved", name: a.name, version, cueCount: snap.cues.length };
}

export type MakeResult = { kind: "created"; sessionId: string; cues: number } | { kind: "disabled" } | { kind: "error"; removed: boolean };
/** Make a new show from template content. New ids for everything; cues start as drafts; start times are not carried. If any step fails, what was made is removed again. */
export async function createShowFrom(client: SupabaseClient, a: { eventId: string; snapshot: TemplateSnapshot; template: { name: string; version: number } | null; dayLabel: string; sessionLabel: string; userId: string }): Promise<MakeResult> {
  const sessionId = crypto.randomUUID();
  const sort = await client.from("sessions").select("sort_order").eq("event_id", a.eventId).order("sort_order", { ascending: false }).limit(1);
  if (sort.error) return { kind: "error", removed: true };
  const ins = await client.from("sessions").insert({ id: sessionId, event_id: a.eventId, sheet_name: a.dayLabel, event_name: "", day_label: a.dayLabel, session_label: a.sessionLabel, sort_order: (((sort.data ?? [])[0] as Row | undefined)?.sort_order as number | undefined ?? 0) + 1 });
  if (ins.error) return { kind: "error", removed: true };
  const made: string[] = [];
  const sectionIds = new Map<string, string>();
  const cleanup = async (): Promise<boolean> => {
    let ok = true;
    for (const id of made) if ((await client.from("programs").delete().eq("id", id).eq("event_id", a.eventId)).error) ok = false;
    for (const id of sectionIds.values()) if ((await client.from("partitions").delete().eq("id", id).eq("event_id", a.eventId)).error) ok = false;
    if ((await client.from("sessions").delete().eq("id", sessionId).eq("event_id", a.eventId)).error) ok = false;
    return ok;
  };
  const keyMap: Record<string, string> = {};
  for (const sec of a.snapshot.sections) {
    const id = crypto.randomUUID();
    const r = await createSection(client, { eventId: a.eventId, sessionId, id, label: sec.label, startTime: null, allowDuplicateName: true });
    if (!r.ok) return { kind: "error", removed: await cleanup() };
    sectionIds.set(sec.key, id);
  }
  for (const c of a.snapshot.cues) {
    // Created through the same RPC as the Add cue form. A template has no source cue row, so the lineage of these cues is the template use recorded below.
    const { data, error } = await client.rpc("insert_program_into_partition", {
      p_event_id: a.eventId, p_session_id: sessionId, p_partition_id: c.sectionKey ? sectionIds.get(c.sectionKey) ?? null : null, p_section_label: null, p_type: c.type, p_name: c.name, p_description: c.stageNotes,
      p_presenter: null, p_presenter_requirement: c.presenterRequirement, p_presenter_contact: null, p_duration: c.durationMinutes, p_start_time: null, p_end_time: null,
      p_audio_mics: c.mic, p_audio_track: c.track, p_video_sidescreen: c.sidescreen, p_backdrop: c.backdrop, p_video_ppt_needed: c.pptSide, p_hall_lights: c.hallLights, p_stage_lights: c.stageLights,
      p_camera_angle: c.cameraAngle, p_props: c.props, p_curtains: c.curtains, p_remarks: null, p_status: "draft", p_color_tag: null, p_auditorium_id: null, p_time_is_computed: false,
    });
    const created = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
    if (error || !created?.id) return { kind: "error", removed: await cleanup() };
    made.push(created.id);
    keyMap[c.key] = created.id;
  }
  if (a.template) {
    const u = await client.from("template_uses").insert({ id: crypto.randomUUID(), event_id: a.eventId, template_name: a.template.name, template_version: a.template.version, session_id: sessionId, key_map: keyMap, created_by: a.userId });
    if (u.error) return notEnabled(u.error) ? { kind: "disabled" } : { kind: "error", removed: await cleanup() };
  }
  return { kind: "created", sessionId, cues: made.length };
}

export type Review = { kind: "ok"; name: string; baseVersion: number; latestVersion: number; reviewedVersion: number | null; preview: UpdatePreview; upToDate: boolean } | { kind: "none" } | { kind: "disabled" } | { kind: "error" };
/** What newer template content would change in a show made from an older version, split into "would apply" and "you changed this, kept". Changes nothing. */
export async function reviewUpdate(client: SupabaseClient, a: { eventId: string; sessionId: string }): Promise<Review> {
  const use = await client.from("template_uses").select("template_name, template_version, key_map, reviewed_version").eq("event_id", a.eventId).eq("session_id", a.sessionId).maybeSingle();
  if (use.error) return notEnabled(use.error) ? { kind: "disabled" } : { kind: "error" };
  if (!use.data) return { kind: "none" };
  const u = use.data as Row;
  const [base, latest] = await Promise.all([getVersion(client, a.eventId, u.template_name as string, u.template_version as number), getVersion(client, a.eventId, u.template_name as string)]);
  if (!base.ok || !latest.ok) return { kind: "error" };
  if (!base.row || !latest.row) return { kind: "error" };
  const keyMap = u.key_map as Record<string, string>;
  const cueIds = Object.values(keyMap);
  const rows = cueIds.length ? await client.from("programs").select("*").eq("event_id", a.eventId).in("id", cueIds) : { data: [], error: null };
  if (rows.error) return { kind: "error" };
  const preview = previewUpdate(base.row.snapshot, latest.row.snapshot, keyMap, ((rows.data ?? []) as Row[]).map((r) => ({ id: r.id as string, values: { ...localValues(r), name: r.name } })));
  return { kind: "ok", name: base.row.name, baseVersion: base.row.version, latestVersion: latest.row.version, reviewedVersion: (u.reviewed_version as number | null) ?? null, preview, upToDate: base.row.version === latest.row.version };
}

export type ApplyResult = { kind: "applied"; applied: number; skipped: { cueId: string; reason: string }[]; reviewed: number } | { kind: "none" } | { kind: "disabled" } | { kind: "error" };
/** Apply ONLY the chosen field changes (cueId + field) from the review. Each is a versioned write; a cue that changed meanwhile is skipped and reported. */
export async function applyUpdate(client: SupabaseClient, a: { eventId: string; sessionId: string; picks: { cueId: string; field: keyof TCue }[] }): Promise<ApplyResult> {
  const rv = await reviewUpdate(client, { eventId: a.eventId, sessionId: a.sessionId });
  if (rv.kind !== "ok") return rv.kind === "none" ? { kind: "none" } : rv.kind === "disabled" ? { kind: "disabled" } : { kind: "error" };
  const allowed = new Map(rv.preview.apply.map((x) => [`${x.cueId}|${x.field}`, x]));
  const byCue = new Map<string, { field: keyof TCue; to: unknown }[]>();
  const skipped: { cueId: string; reason: string }[] = [];
  for (const p of a.picks) {
    const ok = allowed.get(`${p.cueId}|${p.field}`);
    if (!ok) { skipped.push({ cueId: p.cueId, reason: `${String(p.field)} isn't something the template would change, or you changed it yourself.` }); continue; }
    byCue.set(p.cueId, [...(byCue.get(p.cueId) ?? []), { field: p.field, to: ok.to }]);
  }
  let applied = 0;
  for (const [cueId, changes] of byCue) {
    const cur = await client.from("programs").select("id, version").eq("id", cueId).eq("event_id", a.eventId).maybeSingle();
    if (cur.error || !cur.data) { skipped.push({ cueId, reason: "The cue couldn't be read." }); continue; }
    const patch: Row = {};
    for (const c of changes) if (c.field !== "key" && c.field !== "sectionKey") patch[TCUE_COLUMN[c.field as keyof typeof TCUE_COLUMN]] = c.to;
    const w = await casUpdateProgram(client, { id: cueId, eventId: a.eventId, version: (cur.data as Row).version as number, patch });
    if (w.kind === "ok") applied += changes.length; else skipped.push({ cueId, reason: w.kind === "stale" ? "Someone changed this cue a moment ago. Review again." : "The change couldn't be saved." });
  }
  // Mark this version as looked at so the "update available" note clears for it; if that fails the update is still reported as applied and the note simply stays.
  await client.from("template_uses").update({ reviewed_version: rv.latestVersion }).eq("event_id", a.eventId).eq("session_id", a.sessionId);
  return { kind: "applied", applied, skipped, reviewed: rv.latestVersion };
}
export { diffTemplates, TEMPLATE_SCHEMA };
