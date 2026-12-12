import type { Partition, Program } from "@/lib/types";
import { fingerprint } from "@/lib/domain/requirements";

/** What a cue says, for the purpose of "did it change after somebody confirmed it". Contacts are deliberately not part of it. */
export function cueFingerprintOf(p: Program): string {
  return fingerprint([
    p.title, p.type, p.status, p.scheduledStart, p.scheduledEnd, p.durationMinutes, p.presenter, p.presenterRequirement, p.auditoriumId,
    p.audio.mic, p.audio.track, p.video.sidescreen, p.video.backdrop, p.video.pptSide, p.lights.hall, p.lights.stage, p.cameraAngle, p.props, p.curtains, p.stageNotes, p.notes,
  ]);
}

export interface CueMeta {
  id: string;
  showId: string;
  showLabel: string;
  title: string;
  order: number;
  start: string | null;
  presenter: string | null;
  mic: boolean;
  /** Cut or otherwise not part of the run: its requirements do not block. */
  inactive: boolean;
  /** The section (partition) the cue belongs to, or null = not in a section. */
  sectionId: string | null;
}

/** A section as the plan has it NOW: its parent show and its member cues, with the cut ones kept visible but marked. */
export interface SectionMeta {
  id: string;
  showId: string;
  showLabel: string;
  label: string;
  order: number;
  /** Member cues in order, cut ones included. */
  cueIds: string[];
  /** Members that are not cut. A section requirement affects these. */
  activeCueIds: string[];
  /** The parent show is archived or cancelled. */
  showInactive: boolean;
}

export function cueIndex(sessions: { id: string; sessionLabel: string; dayLabel: string; cancelledAt?: string | null; archivedAt?: string | null; items: Program[]; partitions?: Partition[] }[]): { meta: Record<string, CueMeta>; fingerprints: Record<string, string>; sections: Record<string, SectionMeta> } {
  const meta: Record<string, CueMeta> = {};
  const fingerprints: Record<string, string> = {};
  const sections: Record<string, SectionMeta> = {};
  for (const s of sessions) {
    for (const p of s.items) {
      meta[p.id] = { id: p.id, showId: s.id, showLabel: `${s.dayLabel} ${s.sessionLabel}`.trim(), title: p.title, order: p.order, start: p.scheduledStart, presenter: p.presenter, mic: p.audio.mic, inactive: p.status === "cut" || Boolean(s.cancelledAt || s.archivedAt), sectionId: p.partitionId ?? null };
      fingerprints[p.id] = cueFingerprintOf(p);
    }
    for (const part of s.partitions ?? []) {
      const members = s.items.filter((p) => p.partitionId === part.id).sort((a, b) => a.order - b.order);
      sections[part.id] = {
        id: part.id, showId: s.id, showLabel: `${s.dayLabel} ${s.sessionLabel}`.trim(), label: part.label, order: part.sortOrder,
        cueIds: members.map((p) => p.id), activeCueIds: members.filter((p) => p.status !== "cut").map((p) => p.id), showInactive: Boolean(s.cancelledAt || s.archivedAt),
      };
      fingerprints[part.id] = fingerprint(["section", part.label, ...members.flatMap((p) => [p.id, fingerprints[p.id]])]);
    }
  }
  return { meta, fingerprints, sections };
}
