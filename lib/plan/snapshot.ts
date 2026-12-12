// Inventory KF-114/KF-015: an issued plan is an immutable, self-contained
// snapshot of the RESOLVED plan (times after the duration cascade) keyed by
// stable cue IDs. Pure: built from `Session[]` as fetchSessions() returns it.
//
// Scope. Issued versions are readable by every member of the event, viewers
// included, so the snapshot never contains presenter contact details. It holds
// planning content only: no actuals, readiness, acknowledgements or live
// state (those are separate dimensions, inventory KF-017).

import { createHash } from "node:crypto";
import type { Session } from "@/lib/types";

export const PLAN_SNAPSHOT_SCHEMA = 1;

export interface SnapshotCue {
  id: string;
  order: number;
  sectionId: string | null;
  type: "item" | "break";
  name: string;
  start: string | null;
  end: string | null;
  durationMinutes: number;
  timeIsComputed: boolean;
  status: string;
  auditoriumId: string | null;
  presenter: string | null;
  presenterRequirement: string | null;
  description: string | null;
  mic: boolean;
  track: boolean;
  sidescreen: string;
  backdrop: boolean;
  pptSide: boolean;
  hallLights: string | null;
  stageLights: string | null;
  cameraAngle: string | null;
  props: string | null;
  curtains: string | null;
  notes: string | null;
  colorTag: string | null;
}

export interface SnapshotSession {
  id: string;
  dayLabel: string;
  sessionLabel: string;
  sections: { id: string; label: string; startTime: string | null; sortOrder: number }[];
  cues: SnapshotCue[];
}

export interface PlanSnapshot {
  schema: number;
  sessions: SnapshotSession[];
}

const orNull = (v: string | null | undefined) => (v === undefined || v === "" ? null : v);

export function buildPlanSnapshot(sessions: Session[]): PlanSnapshot {
  return {
    schema: PLAN_SNAPSHOT_SCHEMA,
    sessions: sessions.map((s) => ({
      id: s.id,
      dayLabel: s.dayLabel,
      sessionLabel: s.sessionLabel,
      sections: [...s.partitions]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        // Position is the array index; the stored number is not meaning, so it is
        // normalised and a renumbering that keeps the order is not a change.
        .map((p, i) => ({ id: p.id, label: p.label, startTime: orNull(p.startTime), sortOrder: i + 1 })),
      cues: [...s.items]
        .sort((a, b) => a.order - b.order)
        .map((p, i) => ({
          id: p.id,
          order: i + 1,
          sectionId: p.partitionId,
          type: p.type,
          name: p.title,
          start: orNull(p.scheduledStart),
          end: orNull(p.scheduledEnd),
          durationMinutes: p.durationMinutes,
          timeIsComputed: p.timeIsComputed,
          status: p.status,
          auditoriumId: orNull(p.auditoriumId),
          presenter: orNull(p.presenter),
          presenterRequirement: orNull(p.presenterRequirement),
          description: orNull(p.stageNotes),
          mic: p.audio.mic,
          track: p.audio.track,
          sidescreen: p.video.sidescreen,
          backdrop: p.video.backdrop,
          pptSide: p.video.pptSide,
          hallLights: orNull(p.lights.hall),
          stageLights: orNull(p.lights.stage),
          cameraAngle: orNull(p.cameraAngle),
          props: orNull(p.props),
          curtains: orNull(p.curtains),
          notes: orNull(p.notes),
          colorTag: orNull(p.colorTag),
        })),
    })),
  };
}

/** Deterministic: same plan content -> same hash, independent of key order in storage. */
export function hashPlanSnapshot(snapshot: PlanSnapshot): string {
  return createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
