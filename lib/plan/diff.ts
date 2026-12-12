// Inventory KF-116/KF-117: a meaningful diff between two plan snapshots.
// Cues are matched by stable ID (never by row number or name), so a rename or
// a reorder is recognised as such rather than as a delete plus an add.
//
// Meaning, not just bytes. Every change carries `consequential`: whether it
// can change what someone does on the day (time, length, who, where, whether
// the cue runs, what kind of cue it is, where it sits, whether it exists) as
// opposed to a note or colour. A consumer can then ask for review of only the
// consequential ones (live amendments) and show the rest quietly.

import type { PlanSnapshot, SnapshotCue, SnapshotSession } from "./snapshot";

// `order` is positional (normalised when the snapshot is built) and is reported
// as a move, never as a field. `sectionId` is reported as "Section" with the
// section names, so a cue moving between sections is visible.
export type FieldKey = Exclude<keyof SnapshotCue, "id" | "order">;

const CONSEQUENTIAL_FIELDS = new Set<FieldKey>([
  "name",
  "type",
  "sectionId",
  "start",
  "end",
  "durationMinutes",
  "status",
  "auditoriumId",
  "presenter",
  "presenterRequirement",
  "mic",
  "track",
  "sidescreen",
  "backdrop",
  "pptSide",
  "hallLights",
  "stageLights",
  "cameraAngle",
  "props",
  "curtains",
]);

export const FIELD_LABEL: Record<FieldKey, string> = {
  name: "Name",
  type: "Type",
  sectionId: "Section",
  start: "Start",
  end: "End",
  durationMinutes: "Duration (min)",
  timeIsComputed: "Time calculated",
  status: "Status",
  auditoriumId: "Auditorium",
  presenter: "Presenter",
  presenterRequirement: "Presenter requirement",
  description: "Description",
  mic: "Mics",
  track: "Audio track",
  sidescreen: "Sidescreen",
  backdrop: "Backdrop",
  pptSide: "Slides needed",
  hallLights: "Hall lights",
  stageLights: "Stage lights",
  cameraAngle: "Camera angle",
  props: "Props",
  curtains: "Curtains",
  notes: "Notes",
  colorTag: "Colour tag",
};

export interface FieldChange {
  field: FieldKey;
  label: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
  consequential: boolean;
}

export type CueChange =
  | { kind: "added"; cueId: string; name: string; sessionId: string; consequential: true }
  | { kind: "removed"; cueId: string; name: string; sessionId: string; consequential: true }
  | { kind: "moved"; cueId: string; name: string; fromSessionId: string; toSessionId: string; fromPosition: number; toPosition: number; consequential: true }
  | { kind: "changed"; cueId: string; name: string; sessionId: string; fields: FieldChange[]; consequential: boolean };

export interface SectionChange {
  sessionId: string;
  sectionId: string;
  label: string;
  kind: "added" | "removed" | "renamed" | "start-changed" | "moved";
  before?: string | null;
  after?: string | null;
  /** Only for kind "moved": 1-based positions within the session. */
  fromPosition?: number;
  toPosition?: number;
  consequential: boolean;
}

export type SessionChange =
  | { sessionId: string; kind: "added" | "removed"; label: string; consequential: true }
  | { sessionId: string; kind: "day-changed" | "name-changed"; label: string; before: string; after: string; consequential: true }
  | { sessionId: string; kind: "moved"; label: string; fromPosition: number; toPosition: number; consequential: true };

export interface PlanDiff {
  identical: boolean;
  /** Set when the two snapshots were built with different schema versions. */
  schema: { before: number; after: number } | null;
  sessions: SessionChange[];
  sections: SectionChange[];
  cues: CueChange[];
  summary: {
    added: number;
    removed: number;
    moved: number;
    changed: number;
    consequential: number;
    minor: number;
  };
}

/** Indices (into `seq`) of one longest strictly increasing subsequence. O(n log n). */
function lisIndices(seq: number[]): Set<number> {
  const tails: number[] = [];
  const tailIdx: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < seq[i]) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = seq[i];
    tailIdx[lo] = i;
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  }
  const out = new Set<number>();
  let k = tailIdx[tails.length - 1];
  while (k !== undefined && k >= 0) {
    out.add(k);
    k = prev[k];
  }
  return out;
}

/**
 * Items present in both lists that are out of the longest common order, with
 * their 1-based positions in each list. An insertion or removal shifts others
 * but never reports them.
 */
function reordered<T extends { id: string }>(before: T[], after: T[]): { item: T; from: number; to: number }[] {
  const oldPos = new Map(before.map((x, i) => [x.id, i]));
  const common = after.map((x, i) => ({ x, i })).filter(({ x }) => oldPos.has(x.id));
  const stay = lisIndices(common.map(({ x }) => oldPos.get(x.id)!));
  return common.flatMap(({ x, i }, k) => (stay.has(k) ? [] : [{ item: x, from: oldPos.get(x.id)! + 1, to: i + 1 }]));
}

const sessionLabel = (s: SnapshotSession) => `${s.dayLabel} · ${s.sessionLabel}`;

export function diffSnapshots(before: PlanSnapshot, after: PlanSnapshot): PlanDiff {
  const sessions: SessionChange[] = [];
  const sections: SectionChange[] = [];
  const cues: CueChange[] = [];

  const bSessions = new Map(before.sessions.map((s) => [s.id, s]));
  const aSessions = new Map(after.sessions.map((s) => [s.id, s]));
  for (const s of after.sessions) if (!bSessions.has(s.id)) sessions.push({ sessionId: s.id, kind: "added", label: sessionLabel(s), consequential: true });
  for (const s of before.sessions) if (!aSessions.has(s.id)) sessions.push({ sessionId: s.id, kind: "removed", label: sessionLabel(s), consequential: true });

  // Session metadata and order, for sessions present in both.
  for (const s of after.sessions) {
    const old = bSessions.get(s.id);
    if (!old) continue;
    if (old.dayLabel !== s.dayLabel) sessions.push({ sessionId: s.id, kind: "day-changed", label: sessionLabel(s), before: old.dayLabel, after: s.dayLabel, consequential: true });
    if (old.sessionLabel !== s.sessionLabel) sessions.push({ sessionId: s.id, kind: "name-changed", label: sessionLabel(s), before: old.sessionLabel, after: s.sessionLabel, consequential: true });
  }
  for (const m of reordered(before.sessions, after.sessions))
    sessions.push({ sessionId: m.item.id, kind: "moved", label: sessionLabel(m.item), fromPosition: m.from, toPosition: m.to, consequential: true });

  // Sections, per session present in both.
  for (const s of after.sessions) {
    const old = bSessions.get(s.id);
    if (!old) continue;
    const oldById = new Map(old.sections.map((x) => [x.id, x]));
    const newById = new Map(s.sections.map((x) => [x.id, x]));
    for (const sec of s.sections) {
      const o = oldById.get(sec.id);
      if (!o) sections.push({ sessionId: s.id, sectionId: sec.id, label: sec.label, kind: "added", consequential: true });
      else {
        if (o.label !== sec.label) sections.push({ sessionId: s.id, sectionId: sec.id, label: sec.label, kind: "renamed", before: o.label, after: sec.label, consequential: false });
        if (o.startTime !== sec.startTime)
          sections.push({ sessionId: s.id, sectionId: sec.id, label: sec.label, kind: "start-changed", before: o.startTime, after: sec.startTime, consequential: true });
      }
    }
    for (const o of old.sections) if (!newById.has(o.id)) sections.push({ sessionId: s.id, sectionId: o.id, label: o.label, kind: "removed", consequential: true });
    for (const m of reordered(old.sections, s.sections))
      sections.push({ sessionId: s.id, sectionId: m.item.id, label: m.item.label, kind: "moved", fromPosition: m.from, toPosition: m.to, consequential: true });
  }

  // Cues, matched by ID across the whole plan.
  type Located = { cue: SnapshotCue; sessionId: string; position: number };
  const locate = (p: PlanSnapshot) => {
    const m = new Map<string, Located>();
    for (const s of p.sessions) s.cues.forEach((cue, position) => m.set(cue.id, { cue, sessionId: s.id, position }));
    return m;
  };
  const b = locate(before);
  const a = locate(after);

  for (const [id, loc] of a) if (!b.has(id)) cues.push({ kind: "added", cueId: id, name: loc.cue.name, sessionId: loc.sessionId, consequential: true });
  for (const [id, loc] of b) if (!a.has(id)) cues.push({ kind: "removed", cueId: id, name: loc.cue.name, sessionId: loc.sessionId, consequential: true });

  // Moves: a cue that changed session, or is out of the longest common order within its session.
  const movedIds = new Set<string>();
  for (const s of after.sessions) {
    const oldSession = bSessions.get(s.id);
    if (!oldSession) continue;
    const common = s.cues.filter((c) => b.get(c.id)?.sessionId === s.id);
    const oldPos = new Map(oldSession.cues.map((c, i) => [c.id, i]));
    const seq = common.map((c) => oldPos.get(c.id)!);
    const stay = lisIndices(seq);
    common.forEach((c, i) => {
      if (!stay.has(i)) movedIds.add(c.id);
    });
  }
  for (const [id, loc] of a) {
    const was = b.get(id);
    if (!was) continue;
    if (was.sessionId !== loc.sessionId) movedIds.add(id);
  }
  for (const id of movedIds) {
    const was = b.get(id)!;
    const now = a.get(id)!;
    cues.push({
      kind: "moved",
      cueId: id,
      name: now.cue.name,
      fromSessionId: was.sessionId,
      toSessionId: now.sessionId,
      fromPosition: was.position + 1,
      toPosition: now.position + 1,
      consequential: true,
    });
  }

  // Field changes (independent of moves: a cue can be both moved and edited).
  const sectionName = (p: PlanSnapshot) => {
    const names = new Map<string, string>();
    for (const s of p.sessions) for (const sec of s.sections) names.set(sec.id, sec.label);
    return (id: string | null) => (id === null ? null : (names.get(id) ?? id));
  };
  const nameBefore = sectionName(before);
  const nameAfter = sectionName(after);
  for (const [id, now] of a) {
    const was = b.get(id);
    if (!was) continue;
    const fields: FieldChange[] = [];
    for (const key of Object.keys(FIELD_LABEL) as FieldKey[]) {
      if (was.cue[key] !== now.cue[key]) {
        const isSection = key === "sectionId";
        const from = isSection ? nameBefore(was.cue.sectionId) : was.cue[key];
        const to = isSection ? nameAfter(now.cue.sectionId) : now.cue[key];
        fields.push({ field: key, label: FIELD_LABEL[key], before: from as FieldChange["before"], after: to as FieldChange["after"], consequential: CONSEQUENTIAL_FIELDS.has(key) });
      }
    }
    if (fields.length > 0) {
      cues.push({ kind: "changed", cueId: id, name: now.cue.name, sessionId: now.sessionId, fields, consequential: fields.some((f) => f.consequential) });
    }
  }

  const order = new Map<string, number>();
  for (const s of after.sessions) s.cues.forEach((c, i) => order.set(c.id, i));
  for (const s of before.sessions) s.cues.forEach((c, i) => !order.has(c.id) && order.set(c.id, 10_000 + i));
  const kindRank = { added: 0, removed: 1, moved: 2, changed: 3 } as const;
  cues.sort((x, y) => (order.get(x.cueId)! - order.get(y.cueId)!) || kindRank[x.kind] - kindRank[y.kind]);

  const consequential =
    sessions.length + sections.filter((x) => x.consequential).length + cues.filter((c) => c.consequential).length;
  const schema = before.schema !== after.schema ? { before: before.schema, after: after.schema } : null;
  const total = sessions.length + sections.length + cues.length + (schema ? 1 : 0);
  return {
    identical: total === 0,
    schema,
    sessions,
    sections,
    cues,
    summary: {
      added: cues.filter((c) => c.kind === "added").length,
      removed: cues.filter((c) => c.kind === "removed").length,
      moved: cues.filter((c) => c.kind === "moved").length,
      changed: cues.filter((c) => c.kind === "changed").length,
      consequential: consequential + (schema ? 1 : 0),
      minor: total - consequential - (schema ? 1 : 0),
    },
  };
}

/** One readable line per change, for lists and notifications. Never claims more than the data shows. */
export function describeCueChange(c: CueChange): string {
  switch (c.kind) {
    case "added":
      return `${c.name} was added.`;
    case "removed":
      return `${c.name} was removed.`;
    case "moved":
      return c.fromSessionId !== c.toSessionId
        ? `${c.name} moved to a different session.`
        : `${c.name} moved from position ${c.fromPosition} to ${c.toPosition}.`;
    case "changed":
      return `${c.name}: ${c.fields.map((f) => `${f.label} ${show(f.before)} → ${show(f.after)}`).join("; ")}.`;
  }
}

export function describeSessionChange(c: SessionChange): string {
  switch (c.kind) {
    case "added":
    case "removed":
      return `Session ${c.label} was ${c.kind}.`;
    case "day-changed":
      return `${c.label}: day changed ${show(c.before)} → ${show(c.after)}.`;
    case "name-changed":
      return `${c.label}: session name changed ${show(c.before)} → ${show(c.after)}.`;
    case "moved":
      return `${c.label} moved from position ${c.fromPosition} to ${c.toPosition}.`;
  }
}

export function describeSectionChange(c: SectionChange): string {
  switch (c.kind) {
    case "start-changed":
      return `Section ${c.label}: start ${show(c.before ?? null)} → ${show(c.after ?? null)}.`;
    case "renamed":
      return `Section renamed ${show(c.before ?? null)} → ${show(c.after ?? null)}.`;
    case "moved":
      return `Section ${c.label} moved from position ${c.fromPosition} to ${c.toPosition}.`;
    default:
      return `Section ${c.label} was ${c.kind}.`;
  }
}

export function describeSchemaChange(c: { before: number; after: number }): string {
  return `The two versions were saved in different formats (${c.before} and ${c.after}); compare them with care.`;
}

function show(v: string | number | boolean | null): string {
  if (v === null || v === "") return "(none)";
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}
