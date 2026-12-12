// Templates and reusable groups (KF-151..154). A template is a numbered, unchangeable version of a show's CONTENT: what the cues are, how long, what equipment,
// how they are grouped. It deliberately does not carry anything operational: no presenter names or contacts, no start times, no statuses beyond draft, no actuals,
// readiness, crew confirmations, credentials, secrets or sent messages. Using a template makes new cues with new identities; updating a show from a newer version is
// a deliberate, previewed choice and never happens by itself.
import type { Program, Session } from "@/lib/types";

export const TEMPLATE_SCHEMA = 1;
export interface TCue {
  /** Stable inside a template across its versions; never a row position. */
  key: string;
  name: string;
  type: "item" | "break";
  durationMinutes: number;
  sectionKey: string | null;
  presenterRequirement: string | null;
  mic: boolean; track: boolean; sidescreen: string; backdrop: boolean; pptSide: boolean;
  hallLights: string | null; stageLights: string | null; cameraAngle: string | null; props: string | null; curtains: string | null; stageNotes: string | null;
}
export interface TSection { key: string; label: string }
export interface TemplateSnapshot { schema: number; cues: TCue[]; sections: TSection[] }

/** What a template never carries, in words, for the confirmation screen. */
export const NOT_CARRIED = ["presenter names and contacts", "start times (lengths are kept; times are recalculated)", "cue status (copies start as drafts)", "actual times from any run", "readiness, confirmations and acknowledgements", "crew assignments and credentials", "locks, history and sent messages", "secrets and links"] as const;

const nz = (s: string | null | undefined) => (s && s.trim() ? s : null);
/** Snapshot a show (or one section of it) as template content. `keyOf` lets a new version keep the keys of the cues it came from. */
export function snapshotOf(session: Session, o: { sectionId?: string | null; keyOf?: (cueId: string) => string | undefined; newKey?: () => string } = {}): TemplateSnapshot {
  const newKey = o.newKey ?? (() => crypto.randomUUID());
  const cues = [...session.items].filter((p) => p.status !== "cut").filter((p) => !o.sectionId || p.partitionId === o.sectionId).sort((a, b) => a.order - b.order);
  const secKey = new Map<string, string>();
  const sections: TSection[] = [];
  for (const p of cues) if (p.partitionId && !secKey.has(p.partitionId)) {
    const label = session.partitions?.find((s) => s.id === p.partitionId)?.label ?? "Section";
    const key = newKey();
    secKey.set(p.partitionId, key);
    sections.push({ key, label });
  }
  return {
    schema: TEMPLATE_SCHEMA,
    sections,
    cues: cues.map((p: Program) => ({ key: o.keyOf?.(p.id) ?? newKey(), name: p.title, type: p.type, durationMinutes: p.durationMinutes, sectionKey: p.partitionId ? secKey.get(p.partitionId) ?? null : null, presenterRequirement: nz(p.presenterRequirement), mic: p.audio.mic, track: p.audio.track, sidescreen: p.video.sidescreen, backdrop: p.video.backdrop, pptSide: p.video.pptSide, hallLights: nz(p.lights.hall), stageLights: nz(p.lights.stage), cameraAngle: nz(p.cameraAngle), props: nz(p.props), curtains: nz(p.curtains), stageNotes: nz(p.stageNotes) })),
  };
}

const FIELDS: (keyof TCue)[] = ["name", "type", "durationMinutes", "presenterRequirement", "mic", "track", "sidescreen", "backdrop", "pptSide", "hallLights", "stageLights", "cameraAngle", "props", "curtains", "stageNotes"];
export interface TChange { key: string; name: string; kind: "added" | "removed" | "changed"; fields: { field: keyof TCue; before: unknown; after: unknown }[] }
/** What differs between two versions of a template, by stable key. */
export function diffTemplates(a: TemplateSnapshot, b: TemplateSnapshot): TChange[] {
  const ma = new Map(a.cues.map((c) => [c.key, c]));
  const mb = new Map(b.cues.map((c) => [c.key, c]));
  const out: TChange[] = [];
  for (const c of b.cues) {
    const o = ma.get(c.key);
    if (!o) { out.push({ key: c.key, name: c.name, kind: "added", fields: [] }); continue; }
    const fields = FIELDS.filter((f) => o[f] !== c[f]).map((f) => ({ field: f, before: o[f], after: c[f] }));
    if (fields.length > 0) out.push({ key: c.key, name: c.name, kind: "changed", fields });
  }
  for (const c of a.cues) if (!mb.has(c.key)) out.push({ key: c.key, name: c.name, kind: "removed", fields: [] });
  return out;
}

export interface LocalCue { id: string; values: Partial<Record<keyof TCue, unknown>> }
export interface UpdatePreview { apply: { cueId: string; key: string; name: string; field: keyof TCue; to: unknown }[]; keepLocal: { cueId: string; key: string; name: string; field: keyof TCue; template: unknown; local: unknown }[]; added: string[]; removed: { cueId: string; name: string }[] }
/**
 * Reviewing an update to reused content: for each changed field, apply it only where the show still has the OLD template value; where the show differs (a local
 * override) keep the show's value and say so. New template cues are offered (not added); template cues that went away are listed (not deleted).
 */
export function previewUpdate(base: TemplateSnapshot, latest: TemplateSnapshot, keyMap: Readonly<Record<string, string>>, local: readonly LocalCue[]): UpdatePreview {
  const byId = new Map(local.map((l) => [l.id, l]));
  const out: UpdatePreview = { apply: [], keepLocal: [], added: [], removed: [] };
  for (const ch of diffTemplates(base, latest)) {
    const cueId = keyMap[ch.key];
    if (ch.kind === "added") { out.added.push(ch.name); continue; }
    if (!cueId || !byId.has(cueId)) { if (ch.kind === "removed") continue; continue; }
    if (ch.kind === "removed") { out.removed.push({ cueId, name: ch.name }); continue; }
    const l = byId.get(cueId)!;
    for (const f of ch.fields) {
      const cur = l.values[f.field];
      if (cur === f.before || (cur === undefined && f.before == null)) out.apply.push({ cueId, key: ch.key, name: String(l.values.name ?? ch.name), field: f.field, to: f.after });
      else out.keepLocal.push({ cueId, key: ch.key, name: String(l.values.name ?? ch.name), field: f.field, template: f.after, local: cur });
    }
  }
  return out;
}

export interface Starter { id: string; name: string; summary: string; cues: { name: string; minutes: number; type?: "item" | "break"; mic?: boolean; track?: boolean; sidescreen?: "slides" | "live_feed" }[] }
/** PROPOSED starting points (not validated with customers): small, editable, and every length is a default to change. */
export const STARTERS: Starter[] = [
  { id: "conference-session", name: "Conference session", summary: "Welcome, two talks, a panel and a close, with a break.", cues: [{ name: "Doors and walk-in", minutes: 15, type: "break" }, { name: "Welcome", minutes: 5, mic: true }, { name: "Talk 1", minutes: 25, mic: true, sidescreen: "slides" }, { name: "Talk 2", minutes: 25, mic: true, sidescreen: "slides" }, { name: "Break", minutes: 15, type: "break" }, { name: "Panel", minutes: 30, mic: true }, { name: "Close", minutes: 5, mic: true }] },
  { id: "concert-evening", name: "Concert evening", summary: "House open, opener, interval, headliner, encore.", cues: [{ name: "House open", minutes: 30, type: "break" }, { name: "Opening act", minutes: 40, mic: true, track: true }, { name: "Interval", minutes: 20, type: "break" }, { name: "Headline set", minutes: 60, mic: true, track: true }, { name: "Encore", minutes: 10, mic: true, track: true }] },
  { id: "keynote", name: "Keynote with video", summary: "Intro, opening video, keynote, Q and A.", cues: [{ name: "Intro", minutes: 3, mic: true }, { name: "Opening video", minutes: 4, track: true, sidescreen: "live_feed" }, { name: "Keynote", minutes: 30, mic: true, sidescreen: "slides" }, { name: "Q and A", minutes: 15, mic: true }] },
];
export function snapshotFromStarter(s: Starter, newKey: () => string = () => crypto.randomUUID()): TemplateSnapshot {
  return { schema: TEMPLATE_SCHEMA, sections: [], cues: s.cues.map((c) => ({ key: newKey(), name: c.name, type: c.type ?? "item", durationMinutes: c.minutes, sectionKey: null, presenterRequirement: null, mic: c.mic ?? false, track: c.track ?? false, sidescreen: c.sidescreen ?? "none", backdrop: false, pptSide: false, hallLights: null, stageLights: null, cameraAngle: null, props: null, curtains: null, stageNotes: null })) };
}

/** Template field -> programs column, for the fields a template may write. The one place this mapping lives. */
export const TCUE_COLUMN: Record<Exclude<keyof TCue, "key" | "sectionKey">, string> = {
  name: "name", type: "type", durationMinutes: "duration", presenterRequirement: "presenter_requirement", mic: "audio_mics", track: "audio_track", sidescreen: "video_sidescreen", backdrop: "backdrop", pptSide: "video_ppt_needed",
  hallLights: "hall_lights", stageLights: "stage_lights", cameraAngle: "camera_angle", props: "props", curtains: "curtains", stageNotes: "description",
};
/** The values a program row currently holds for the template-owned fields, for comparing against a template version. */
export function localValues(row: Record<string, unknown>): Partial<Record<keyof TCue, unknown>> {
  const out: Partial<Record<keyof TCue, unknown>> = {};
  for (const [f, col] of Object.entries(TCUE_COLUMN)) out[f as keyof TCue] = row[col] ?? null;
  return out;
}
