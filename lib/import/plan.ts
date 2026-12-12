// Inventory KF-084/088: what an import WOULD do, before anything is written.
//
// Identity rules (never "same name, so same cue"):
//  - A row is recognised as an existing cue only by its Cue ID (the id this app
//    writes in its own exports) matching a cue of the destination session.
//  - Names are only used to WARN about possible duplicates; a name match never
//    links rows and never causes an update.
//  - A Cue ID that belongs to another session of this event is an error. An ID
//    this event does not know is reported and the row is treated as new (the ID
//    is not kept); nothing says whether another event owns it.
//  - The same Cue ID twice in one file makes both rows errors.
//
// Two write modes, because the write contracts differ:
//  - "replace": the existing, established contract (the Excel import's
//    import_cue_sheet): the destination session's cues are replaced as a whole
//    and every cue gets a new id.
//  - "merge": update the cues the file names by Cue ID, add the rest, leave
//    every other cue alone, keep ids. NO write contract for this exists in the
//    database today (see the prepared, unapplied migration), so the plan is
//    computed and shown but cannot be applied.

import type { Program, Session } from "@/lib/types";
import { TARGETS, type TargetKey } from "./mapping";
import type { ConvertedRow, CellIssue, CueDraft } from "./convert";

export type ImportMode = "replace" | "merge";
export type BlankPolicy = "keep" | "clear";
export type RowAction = "create" | "update" | "unchanged" | "error" | "ignored";

export interface FieldChange {
  field: TargetKey;
  label: string;
  before: string;
  after: string;
}

export interface PlannedRow {
  index: number;
  line: number;
  action: RowAction;
  /** Why an "ignored" row is ignored. */
  ignoredReason?: "blank" | "other-session";
  issues: CellIssue[];
  cue: CueDraft | null;
  matchedCueId: string | null;
  changes: FieldChange[];
  notes: string[];
  possibleDuplicateOf: { cueId: string | null; name: string; where: "existing cue" | "earlier row"; rowIndex?: number } | null;
  externalId: string | null;
}

export interface FileSession {
  day: string;
  session: string;
  rows: number;
}

export interface ImportPlan {
  mode: ImportMode;
  blankCells: BlankPolicy;
  rows: PlannedRow[];
  counts: { create: number; update: number; unchanged: number; error: number; ignored: number; possibleDuplicates: number };
  /** The file names several sessions and none was chosen. Nothing can be applied until one is. */
  needsSessionChoice: FileSession[] | null;
  /** Cues that exist now in the destination session. */
  currentCount: number;
  /** replace: current cues that the import deletes. merge: always 0. */
  willDelete: number;
  /** Cues of the destination session the file does not mention (merge keeps them; replace deletes them). */
  untouchedByFile: number;
}

export interface PlanInput {
  rows: ConvertedRow[];
  mode: ImportMode;
  blankCells: BlankPolicy;
  /** The session being imported into; null for a brand-new session. */
  destination: Session | null;
  /** Other sessions of this event, to recognise IDs that belong elsewhere. */
  otherSessions: Session[];
  /** When the file covers several sessions, the one to import. */
  fileSession: { day: string; session: string } | null;
}

const sameKey = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
const dupKey = (name: string) => name.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase();

export function fileSessions(rows: ConvertedRow[]): FileSession[] {
  const map = new Map<string, FileSession>();
  for (const r of rows) {
    if (r.blank || r.day === null || r.session === null) continue;
    const key = `${r.day.toLowerCase()}\u0000${r.session.toLowerCase()}`;
    const e = map.get(key) ?? { day: r.day, session: r.session, rows: 0 };
    e.rows++;
    map.set(key, e);
  }
  return [...map.values()];
}

const LABEL = Object.fromEntries(TARGETS.map((t) => [t.key, t.label])) as Record<TargetKey, string>;

/** The value of a CueDraft field as it appears on an existing cue, as text, for comparison and display. */
function currentValue(p: Program, key: TargetKey, sectionOf: (id: string | null) => string | null): string {
  switch (key) {
    case "section": return sectionOf(p.partitionId) ?? "";
    case "type": return p.type;
    case "name": return p.title;
    case "start": return p.scheduledStart ?? "";
    case "end": return p.scheduledEnd ?? "";
    case "duration": return String(p.durationMinutes);
    case "status": return p.status;
    case "description": return p.stageNotes ?? "";
    case "presenter": return p.presenter ?? "";
    case "presenterRequirement": return p.presenterRequirement ?? "";
    case "presenterContact": return p.presenterContact ?? "";
    case "mic": return p.audio.mic ? "Y" : "";
    case "track": return p.audio.track ? "Y" : "";
    case "sidescreen": return p.video.sidescreen;
    case "backdrop": return p.video.backdrop ? "Y" : "";
    case "pptSide": return p.video.pptSide ? "Y" : "";
    case "hallLights": return p.lights.hall ?? "";
    case "stageLights": return p.lights.stage ?? "";
    case "cameraAngle": return p.cameraAngle ?? "";
    case "props": return p.props ?? "";
    case "curtains": return p.curtains ?? "";
    case "notes": return p.notes ?? "";
    case "colorTag": return p.colorTag ?? "";
    default: return "";
  }
}

function draftValue(c: CueDraft, key: TargetKey): string {
  switch (key) {
    case "section": return c.section ?? "";
    case "type": return c.type;
    case "name": return c.name;
    case "start": return c.start ?? "";
    case "end": return c.end ?? "";
    case "duration": return String(c.duration);
    case "status": return c.status;
    case "description": return c.description ?? "";
    case "presenter": return c.presenter ?? "";
    case "presenterRequirement": return c.presenterRequirement ?? "";
    case "presenterContact": return c.presenterContact ?? "";
    case "mic": return c.mic ? "Y" : "";
    case "track": return c.track ? "Y" : "";
    case "sidescreen": return c.sidescreen;
    case "backdrop": return c.backdrop ? "Y" : "";
    case "pptSide": return c.pptSide ? "Y" : "";
    case "hallLights": return c.hallLights ?? "";
    case "stageLights": return c.stageLights ?? "";
    case "cameraAngle": return c.cameraAngle ?? "";
    case "props": return c.props ?? "";
    case "curtains": return c.curtains ?? "";
    case "notes": return c.notes ?? "";
    case "colorTag": return c.colorTag ?? "";
    default: return "";
  }
}

/** Fields that can be compared between a file row and an existing cue (everything importable except routing columns). */
const COMPARABLE = TARGETS.map((t) => t.key).filter((k) => !["id", "day", "session"].includes(k));

export function planImport(input: PlanInput): ImportPlan {
  const { mode, blankCells, destination, otherSessions } = input;
  const current = destination?.items ?? [];
  const sectionOf = (id: string | null) => (id ? (destination?.partitions.find((p) => p.id === id)?.label ?? null) : null);
  const currentById = new Map(current.map((p) => [p.id, p]));
  const elsewhere = new Map<string, string>();
  for (const s of otherSessions) for (const p of s.items) elsewhere.set(p.id, `${s.dayLabel} • ${s.sessionLabel}`);
  const currentNames = new Map<string, Program>();
  for (const p of current) if (!currentNames.has(dupKey(p.title))) currentNames.set(dupKey(p.title), p);

  const fsessions = fileSessions(input.rows);
  const needsChoice = fsessions.length > 1 && input.fileSession === null;

  // duplicate ids in the file (among rows that are in play)
  const inPlay = (r: ConvertedRow) =>
    !r.blank && (input.fileSession === null || r.day === null || (sameKey(r.day, input.fileSession.day) && sameKey(r.session, input.fileSession.session)));
  const idCounts = new Map<string, number>();
  for (const r of input.rows) if (inPlay(r) && r.externalId) idCounts.set(r.externalId, (idCounts.get(r.externalId) ?? 0) + 1);

  const seenNames = new Map<string, number>();
  const seenIds = new Set<string>();
  const rows: PlannedRow[] = input.rows.map((r): PlannedRow => {
    const base = { index: r.index, line: r.line, issues: [...r.issues], cue: r.cue, matchedCueId: null as string | null, changes: [] as FieldChange[], notes: [] as string[], possibleDuplicateOf: null as PlannedRow["possibleDuplicateOf"], externalId: r.externalId };
    if (r.blank) return { ...base, action: "ignored", ignoredReason: "blank", cue: null };
    if (!inPlay(r)) return { ...base, action: "ignored", ignoredReason: "other-session", cue: null, notes: [`Belongs to “${r.day} • ${r.session}”, not the session chosen for this import.`] };
    const hasError = r.issues.some((i) => i.severity === "error");
    if (hasError || !r.cue) return { ...base, action: "error" };

    if (r.externalId && (idCounts.get(r.externalId) ?? 0) > 1) {
      return { ...base, action: "error", cue: null, issues: [...r.issues, { field: "id", severity: "error", message: `The Cue ID ${r.externalId} appears on more than one row, so it is unclear which row it describes.`, raw: r.externalId }] };
    }

    let matched: Program | null = null;
    const notes: string[] = [];
    if (r.externalId) {
      matched = currentById.get(r.externalId) ?? null;
      if (!matched) {
        const where = elsewhere.get(r.externalId);
        if (where) {
          return { ...base, action: "error", cue: null, issues: [...r.issues, { field: "id", severity: "error", message: `This Cue ID belongs to a cue in “${where}”, not in the session being imported into. It was not matched. Import into that session, or clear the ID to add it as a new cue.`, raw: r.externalId }] };
        }
        notes.push("The Cue ID is not a cue of this session, so it is not used. This row is added as a new cue.");
      }
    }

    // possible duplicate by name: a warning only; never a match
    let possibleDuplicateOf: PlannedRow["possibleDuplicateOf"] = null;
    if (!matched) {
      const k = dupKey(r.cue.name);
      const existing = currentNames.get(k);
      if (existing && mode === "merge") possibleDuplicateOf = { cueId: existing.id, name: existing.title, where: "existing cue" };
      else if (seenNames.has(k)) possibleDuplicateOf = { cueId: null, name: r.cue.name, where: "earlier row", rowIndex: seenNames.get(k)! };
    }
    if (!seenNames.has(dupKey(r.cue.name))) seenNames.set(dupKey(r.cue.name), r.index);
    if (r.externalId) seenIds.add(r.externalId);

    if (mode === "replace") {
      if (matched) notes.push("Recognised as an existing cue by its Cue ID, but replacing a session gives every cue a new ID.");
      return { ...base, action: "create", matchedCueId: matched?.id ?? null, notes, possibleDuplicateOf };
    }

    if (!matched) return { ...base, action: "create", notes, possibleDuplicateOf };

    // merge: compare only fields the file actually provided (and, if the policy is "clear", blank mapped cells too)
    const changes: FieldChange[] = [];
    for (const key of COMPARABLE) {
      // Fields the file gave a value for are compared. A mapped column left blank only counts
      // when the operator chose "blank cells clear the value"; otherwise the cue keeps its value.
      if (!r.provided.has(key) && !(blankCells === "clear" && r.mapped.has(key))) continue;
      const before = currentValue(matched, key, sectionOf);
      const after = draftValue(r.cue, key);
      if (before !== after) changes.push({ field: key, label: LABEL[key], before: before || "(none)", after: after || "(none)" });
    }
    if (changes.length === 0) return { ...base, action: "unchanged", matchedCueId: matched.id, notes, possibleDuplicateOf };
    return { ...base, action: "update", matchedCueId: matched.id, changes, notes, possibleDuplicateOf };
  });

  const counts = { create: 0, update: 0, unchanged: 0, error: 0, ignored: 0, possibleDuplicates: 0 };
  for (const r of rows) {
    counts[r.action]++;
    if (r.possibleDuplicateOf) counts.possibleDuplicates++;
  }
  const mentioned = new Set(rows.map((r) => r.matchedCueId).filter((x): x is string => !!x));
  return {
    mode,
    blankCells,
    rows,
    counts,
    needsSessionChoice: needsChoice ? fsessions : null,
    currentCount: current.length,
    willDelete: mode === "replace" ? current.length : 0,
    untouchedByFile: mode === "merge" ? current.filter((p) => !mentioned.has(p.id)).length : 0,
  };
}

/** Can this plan be written with a contract that exists today? */
export function applicability(plan: ImportPlan, opts: { acceptSubset: boolean }): { canApply: boolean; reason: string | null } {
  if (plan.mode === "merge") {
    return { canApply: false, reason: "Updating cues by Cue ID while keeping the others needs a database function that has been prepared but not applied. Preview only for now. Use “Replace the session” to write." };
  }
  if (plan.needsSessionChoice) return { canApply: false, reason: "This file covers more than one session. Choose which one to import." };
  const writable = plan.counts.create;
  if (writable === 0) return { canApply: false, reason: "There are no valid rows to import." };
  if (plan.counts.error > 0 && !opts.acceptSubset) {
    return { canApply: false, reason: `${plan.counts.error} ${plan.counts.error === 1 ? "row has" : "rows have"} errors. Fix them, or choose to import only the valid rows.` };
  }
  return { canApply: true, reason: null };
}
