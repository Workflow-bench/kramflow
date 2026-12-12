// Department lenses (KF-146, 405, 406, 407, 409): each team sees the part of the plan that is theirs, with enough parent context to read it, and what changed
// since the last issued version. Read only. A lens shows approved plan facts; it is not a console, owns no programming, and records no live action.
import type { FieldKey, PlanDiff } from "@/lib/plan/diff";
import type { Program, Session } from "@/lib/types";

/** Canonical department ids. Labels and order are event-local and may change; the id (and so every permission tied to it) never does. */
export const DEPARTMENT_IDS = ["audio", "lighting", "playback", "stage"] as const;
export type DepartmentId = (typeof DEPARTMENT_IDS)[number];
export const isDepartment = (v: unknown): v is DepartmentId => typeof v === "string" && (DEPARTMENT_IDS as readonly string[]).includes(v);
const DEFAULT_LABEL: Record<DepartmentId, string> = { audio: "Audio", lighting: "Lighting", playback: "Playback", stage: "Stage" };
/** Plan fields that belong to a department, in the snapshot diff's vocabulary. */
export const DEPT_DIFF_FIELDS: Record<DepartmentId, readonly FieldKey[]> = {
  audio: ["mic", "track", "presenter", "presenterRequirement"],
  lighting: ["hallLights", "stageLights", "start", "durationMinutes"],
  playback: ["sidescreen", "backdrop", "pptSide", "cameraAngle", "start", "durationMinutes"],
  stage: ["props", "curtains", "presenterRequirement", "auditoriumId"],
};

export interface LabelRecord { department: string; label: string; sortOrder?: number }
/** Event-local names and order. A department with no record keeps its default name; an unknown id in a record is ignored (it can never become a new department). */
export function departmentsFor(records: readonly LabelRecord[]): { id: DepartmentId; label: string }[] {
  const local = new Map<DepartmentId, { label: string; order: number }>();
  for (const r of records) if (isDepartment(r.department) && r.label.trim()) local.set(r.department, { label: r.label.trim(), order: r.sortOrder ?? 1000 });
  return DEPARTMENT_IDS.map((id, i) => ({ id, label: local.get(id)?.label ?? DEFAULT_LABEL[id], order: local.get(id)?.order ?? 1000 + i })).sort((a, b) => a.order - b.order).map(({ id, label }) => ({ id, label }));
}

/** `kind` is the file's own classification (the media asset kind). Audio relevance follows it: only an audio asset is an audio-department fact; a video or slides file is not. */
export interface MediaFact { cueId: string | null; name: string; kind: "video" | "audio" | "slides" | "image" | "document" | "other"; version: number; approved: boolean; source: string | null; destination: string | null; inPoint: string | null; outPoint: string | null; backup: string | null; backupReady: boolean | null }
export interface LensRow {
  id: string;
  order: number;
  title: string;
  sectionLabel: string | null;
  start: string | null;
  presenter: string | null;
  items: { label: string; text: string }[];
  /** Notes that explain a handoff or a source change for this cue. */
  flags: string[];
  media: MediaFact[];
}
export interface Lens { department: DepartmentId; show: string; rows: LensRow[]; irrelevant: number }

const nz = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);
function instructions(dept: DepartmentId, p: Program): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  const add = (label: string, text: string | null) => { if (text) out.push({ label, text }); };
  if (dept === "audio") {
    add("Mics", p.audio.mic ? "Mic needed" : null);
    add("Playback", p.audio.track ? "Audio track" : null);
    add("Presenter", nz(p.presenter));
    add("Presenter needs", nz(p.presenterRequirement));
    add("Stage notes", nz(p.stageNotes));
  } else if (dept === "lighting") {
    add("Hall lights", nz(p.lights.hall));
    add("Stage lights", nz(p.lights.stage));
  } else if (dept === "playback") {
    add("Side screens", p.video.sidescreen !== "none" ? p.video.sidescreen.replace("_", " ") : null);
    add("Backdrop", p.video.backdrop ? "Backdrop on" : null);
    add("Slides", p.video.pptSide ? "Slides on the side" : null);
    add("Camera", nz(p.cameraAngle));
  } else {
    add("Props", nz(p.props));
    add("Curtains", nz(p.curtains));
    add("Presenter needs", nz(p.presenterRequirement));
    add("Stage notes", nz(p.stageNotes));
  }
  return out;
}

/** Rows for one department in one show. Cut cues are left out; cues with nothing for this department are counted, not drawn. */
export function buildLens(dept: DepartmentId, session: Session, media: readonly MediaFact[] = []): Lens {
  const cues = [...session.items].filter((p) => p.status !== "cut").sort((a, b) => a.order - b.order);
  const section = new Map((session.partitions ?? []).map((s) => [s.id, s.label]));
  const rows: LensRow[] = [];
  let irrelevant = 0;
  let prevMic: Program | null = null;
  let prevTrack = false;
  for (const p of cues) {
    const flags: string[] = [];
    if (dept === "audio") {
      if (p.audio.mic && prevMic && nz(p.presenter) && nz(prevMic.presenter) && p.presenter !== prevMic.presenter) flags.push(`Mic handoff: ${prevMic.presenter} → ${p.presenter}.`);
      if (p.audio.track !== prevTrack) flags.push(p.audio.track ? "Playback track starts here." : "Playback track ends here.");
      if (p.audio.mic) prevMic = p;
      prevTrack = p.audio.track;
    }
    const linked = media.filter((m) => m.cueId === p.id);
    // Playback shows every linked file; Audio shows only audio files (a cue whose only link is a video is not an audio cue). Other departments show none.
    const mine = dept === "playback" ? linked : dept === "audio" ? linked.filter((m) => m.kind === "audio") : [];
    const items = instructions(dept, p);
    if (items.length === 0 && flags.length === 0 && mine.length === 0) { irrelevant += 1; continue; }
    rows.push({ id: p.id, order: p.order, title: p.title, sectionLabel: p.partitionId ? section.get(p.partitionId) ?? null : null, start: p.scheduledStart, presenter: p.presenter, items, flags, media: mine });
  }
  return { department: dept, show: `${session.dayLabel} ${session.sessionLabel}`.trim(), rows, irrelevant };
}

export interface LensChange { cueId: string; name: string; text: string; sessionId: string }
/** What changed for this department since the compared version, by cue id (so a reorder or rename never loses the reference). */
export function lensChanges(dept: DepartmentId, diff: PlanDiff | null): LensChange[] {
  if (!diff) return [];
  const fields = new Set<FieldKey>(DEPT_DIFF_FIELDS[dept]);
  const out: LensChange[] = [];
  const show = (v: unknown) => (v === null || v === "" ? "none" : String(v));
  for (const c of diff.cues) {
    if (c.kind === "added") out.push({ cueId: c.cueId, name: c.name, sessionId: c.sessionId, text: "New cue." });
    else if (c.kind === "removed") out.push({ cueId: c.cueId, name: c.name, sessionId: c.sessionId, text: "Removed from the plan." });
    else if (c.kind === "moved") out.push({ cueId: c.cueId, name: c.name, sessionId: c.toSessionId, text: c.fromSessionId !== c.toSessionId ? "Moved to this show." : `Moved from position ${c.fromPosition} to ${c.toPosition}.` });
    else for (const f of c.fields) if (fields.has(f.field)) out.push({ cueId: c.cueId, name: c.name, sessionId: c.sessionId, text: `${f.label}: ${show(f.before)} → ${show(f.after)}` });
  }
  return out;
}
export const LIGHTING_DISCLAIMER = "These are the plan's lighting notes and the cue identifiers they hang on. Look, fade and console cue programming are owned by the lighting console, not by this plan.";
export const PLAYBACK_DISCLAIMER = "No playback device is connected, so command outcomes are not recorded here. This is the approved plan for each cue, not proof that anything played.";
