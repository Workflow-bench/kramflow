// Inventory KF-083/088: turn a reviewed import plan into the payload of an
// existing write contract. Only the "replace" payload can be sent today.

import { slugify, type ParsedCueSheet, type ParsedPartition, type ParsedProgram } from "@/lib/parse-cuesheet";
import type { Session } from "@/lib/types";
import type { CueDraft } from "./convert";
import type { TargetKey } from "./mapping";
import type { ImportPlan, PlannedRow } from "./plan";

export interface ReplaceDestination {
  /** The session being replaced, or null to create a new one. */
  existing: Session | null;
  dayLabel: string;
  sessionLabel: string;
  eventName: string;
  /** Position of the session among the event's sessions. */
  sortOrder: number;
  /** Ids of the event's sessions as stored. Only used to pick an id for a NEW session that cannot collide with one. */
  existingSessionIds?: string[];
}

/**
 * An id for a session being CREATED. import_cue_sheet maps a submitted id to
 * the event's own session when one exists, so an id that equals (or is the
 * un-suffixed form of) an existing session's id would silently REPLACE that
 * session. This picks a label-derived id and, on any collision, appends -2,
 * -3, ... until neither the id nor its server-scoped form (`id~hash`) is
 * taken. Ids of other events never matter: the server scopes those itself.
 */
export function newSessionId(day: string, sessionLabel: string, existingIds: string[]): string {
  const base = slugify(`${day}-${sessionLabel}`) || "session";
  const taken = (id: string) => existingIds.some((e) => e === id || e.startsWith(`${id}~`));
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
  throw new Error("Couldn't find a free id for the new session.");
}

export function validRows(plan: ImportPlan): PlannedRow[] {
  return plan.rows.filter((r) => r.action === "create" && r.cue !== null);
}

function toProgram(cue: CueDraft, sessionId: string, sortOrder: number, partitionId: string | null): ParsedProgram {
  return {
    sort_order: sortOrder,
    session_id: sessionId,
    section_label: cue.section,
    partition_id: partitionId,
    type: cue.type,
    name: cue.name,
    description: cue.description,
    presenter: cue.presenter,
    presenter_requirement: cue.presenterRequirement,
    presenter_contact: cue.presenterContact,
    duration: cue.duration,
    start_time: cue.start,
    end_time: cue.end,
    audio_mics: cue.mic,
    audio_track: cue.track,
    video_sidescreen: cue.sidescreen,
    backdrop: cue.backdrop,
    video_ppt_needed: cue.pptSide,
    hall_lights: cue.hallLights,
    stage_lights: cue.stageLights,
    camera_angle: cue.cameraAngle,
    props: cue.props,
    curtains: cue.curtains,
    remarks: cue.notes,
    status: cue.status,
    color_tag: cue.colorTag,
  };
}

/**
 * The payload for the established "replace a session" write. Positions are
 * 1..n in file order over the VALID rows only; rows with errors are not in it.
 * Sections come from the Section column in order of first appearance. Cue ids
 * are never sent: the database issues new ones (that is what replace means).
 */
export function buildReplaceSheet(plan: ImportPlan, dest: ReplaceDestination, newId: () => string = () => crypto.randomUUID()): ParsedCueSheet {
  const day = dest.existing?.dayLabel ?? dest.dayLabel;
  const sessionLabel = dest.existing?.sessionLabel ?? dest.sessionLabel;
  // An existing destination keeps the id it is stored under, verbatim, in the
  // session, its sections and its cues. It is never re-derived from labels:
  // labels can be renamed, shared by two sessions, or the id can be an
  // event-scoped one. Only a new session gets a freshly chosen id.
  const sessionId = dest.existing ? dest.existing.id : newSessionId(day, sessionLabel, dest.existingSessionIds ?? []);
  const partitions: ParsedPartition[] = [];
  const partitionByLabel = new Map<string, string>();
  const programs: ParsedProgram[] = [];
  for (const row of validRows(plan)) {
    const cue = row.cue!;
    let partitionId: string | null = null;
    if (cue.section) {
      const key = cue.section.toLowerCase();
      partitionId = partitionByLabel.get(key) ?? null;
      if (!partitionId) {
        partitionId = newId();
        partitionByLabel.set(key, partitionId);
        partitions.push({ id: partitionId, session_id: sessionId, label: cue.section, sort_order: partitions.length + 1, start_time: null });
      }
    }
    programs.push(toProgram(cue, sessionId, programs.length + 1, partitionId));
  }
  return {
    sessions: [
      {
        id: sessionId,
        sheet_name: dest.existing?.sheetName ?? `${day} ${sessionLabel}`.trim(),
        event_name: dest.existing?.eventName ?? dest.eventName,
        day_label: day,
        session_label: sessionLabel,
        sort_order: dest.sortOrder,
      },
    ],
    partitions,
    programs,
  };
}

const COLUMN: Partial<Record<TargetKey, { column: string; get: (c: CueDraft) => string | number | boolean | null }>> = {
  type: { column: "type", get: (c) => c.type },
  name: { column: "name", get: (c) => c.name },
  start: { column: "start_time", get: (c) => c.start },
  end: { column: "end_time", get: (c) => c.end },
  duration: { column: "duration", get: (c) => c.duration },
  status: { column: "status", get: (c) => c.status },
  description: { column: "description", get: (c) => c.description },
  presenter: { column: "presenter", get: (c) => c.presenter },
  presenterRequirement: { column: "presenter_requirement", get: (c) => c.presenterRequirement },
  presenterContact: { column: "presenter_contact", get: (c) => c.presenterContact },
  mic: { column: "audio_mics", get: (c) => c.mic },
  track: { column: "audio_track", get: (c) => c.track },
  sidescreen: { column: "video_sidescreen", get: (c) => c.sidescreen },
  backdrop: { column: "backdrop", get: (c) => c.backdrop },
  pptSide: { column: "video_ppt_needed", get: (c) => c.pptSide },
  hallLights: { column: "hall_lights", get: (c) => c.hallLights },
  stageLights: { column: "stage_lights", get: (c) => c.stageLights },
  cameraAngle: { column: "camera_angle", get: (c) => c.cameraAngle },
  props: { column: "props", get: (c) => c.props },
  curtains: { column: "curtains", get: (c) => c.curtains },
  notes: { column: "remarks", get: (c) => c.notes },
  colorTag: { column: "color_tag", get: (c) => c.colorTag },
};

export interface MergeRow {
  /** Existing cue to update; null for a new cue. */
  id: string | null;
  /** snake_case columns to write, and ONLY those. Anything absent is left as it is. */
  fields: Record<string, string | number | boolean | null>;
}

/**
 * The row shape the prepared (unapplied) merge function takes: for each
 * recognised or new row, ONLY the columns the plan decided to write. Sections
 * are not part of a merge (moving cues between sections is a separate edit).
 * Nothing sends this today; it exists so the design is concrete and testable.
 */
export function buildMergePayload(plan: ImportPlan): MergeRow[] {
  const out: MergeRow[] = [];
  for (const r of plan.rows) {
    if (!r.cue) continue;
    if (r.action === "update") {
      const fields: MergeRow["fields"] = {};
      for (const c of r.changes) {
        const col = COLUMN[c.field];
        if (col) fields[col.column] = col.get(r.cue);
      }
      if (Object.keys(fields).length > 0) out.push({ id: r.matchedCueId, fields });
    } else if (r.action === "create") {
      const fields: MergeRow["fields"] = {};
      for (const col of Object.values(COLUMN)) if (col) fields[col.column] = col.get(r.cue);
      out.push({ id: null, fields });
    }
  }
  return out;
}
