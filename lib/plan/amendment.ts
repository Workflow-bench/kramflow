// Inventory KF-117: review of a consequential amendment. Pure: turns a plan diff into what a reviewer needs to
// decide: which cues, which roles and which outputs are affected, and whether the change is CRITICAL for a show
// that is running right now (and therefore needs an owner's approval before it is issued).
//
// A change is critical only when a live run exists and either
//   - it is structural (a cue or session added, removed or moved), or
//   - it is consequential AND touches the cue on air or one of the next two cues.
// Nothing is critical when no run is live: an edit made days before is a normal edit.

import { FIELD_LABEL, type CueChange, type FieldKey, type PlanDiff } from "./diff";
import type { PlanSnapshot } from "./snapshot";

export const LIVE_WINDOW_AHEAD = 2;

const ROLE_OF_FIELD: Partial<Record<FieldKey, string>> = {
  presenter: "Presenters",
  presenterRequirement: "Presenters",
  mic: "Audio",
  track: "Audio",
  sidescreen: "Video",
  backdrop: "Video",
  pptSide: "Video",
  hallLights: "Lighting",
  stageLights: "Lighting",
  cameraAngle: "Camera",
  props: "Stage",
  curtains: "Stage",
};
const ALL_ROLES = "Everyone running the show";

const OUTPUTS_OF_FIELD: Partial<Record<FieldKey, string[]>> = {
  name: ["General", "Green Room", "Presenter"],
  type: ["General"],
  sectionId: ["General"],
  start: ["General", "Green Room", "Presenter"],
  end: ["General"],
  durationMinutes: ["General", "Presenter"],
  status: ["General", "AV", "Green Room"],
  presenter: ["Green Room"],
  presenterRequirement: ["Green Room"],
  props: ["Green Room"],
  curtains: ["Green Room"],
  mic: ["AV"],
  track: ["AV"],
  sidescreen: ["AV"],
  backdrop: ["AV"],
  pptSide: ["AV"],
  cameraAngle: ["AV"],
  hallLights: ["AV"],
  stageLights: ["AV"],
};
const STRUCTURAL_OUTPUTS = ["General", "AV", "Green Room", "Presenter"];

export interface LiveContext {
  /** The session being run and the position the show is at (1-based). */
  sessionId: string;
  currentOrder: number | null;
}

export interface AffectedCue {
  id: string;
  name: string;
  sessionId: string;
  kinds: string[];
  /** On air now, or one of the next cues. */
  inLiveWindow: boolean;
}

export interface AmendmentReview {
  identical: boolean;
  critical: boolean;
  /** Why it is critical, in words. Empty when it is not. */
  reasons: string[];
  affectedCues: AffectedCue[];
  roles: string[];
  outputs: string[];
  counts: PlanDiff["summary"];
}

function windowIds(snapshot: PlanSnapshot, live: LiveContext | null): Set<string> {
  const out = new Set<string>();
  if (!live || live.currentOrder === null) return out;
  const s = snapshot.sessions.find((x) => x.id === live.sessionId);
  if (!s) return out;
  for (const c of s.cues) if (c.order >= live.currentOrder && c.order <= live.currentOrder + LIVE_WINDOW_AHEAD) out.add(c.id);
  return out;
}

export function reviewAmendment(diff: PlanDiff, before: PlanSnapshot, after: PlanSnapshot, live: LiveContext | null): AmendmentReview {
  const inWindow = new Set([...windowIds(before, live), ...windowIds(after, live)]);
  const affected = new Map<string, AffectedCue>();
  const roles = new Set<string>();
  const outputs = new Set<string>();
  const reasons: string[] = [];
  let critical = false;

  const touch = (c: CueChange, kinds: string[]) => {
    const prev = affected.get(c.cueId);
    const sessionId = c.kind === "moved" ? c.toSessionId : c.sessionId;
    affected.set(c.cueId, { id: c.cueId, name: c.name, sessionId, kinds: [...new Set([...(prev?.kinds ?? []), ...kinds])], inLiveWindow: inWindow.has(c.cueId) });
  };

  for (const c of diff.cues) {
    if (c.kind === "changed") {
      if (!c.consequential) continue; // notes and colour: shown in the diff, not part of the review
      const fields = c.fields.filter((f) => f.consequential);
      touch(c, fields.map((f) => FIELD_LABEL[f.field]));
      for (const f of fields) {
        roles.add(ROLE_OF_FIELD[f.field] ?? ALL_ROLES);
        for (const o of OUTPUTS_OF_FIELD[f.field] ?? []) outputs.add(o);
      }
      if (live && inWindow.has(c.cueId)) {
        critical = true;
        reasons.push(`“${c.name}” is on air or coming up next and ${fields.map((f) => FIELD_LABEL[f.field].toLowerCase()).join(", ")} changes.`);
      }
    } else {
      touch(c, [c.kind]);
      roles.add(ALL_ROLES);
      for (const o of STRUCTURAL_OUTPUTS) outputs.add(o);
      if (live) {
        critical = true;
        reasons.push(`“${c.name}” is ${c.kind === "added" ? "added" : c.kind === "removed" ? "removed" : "moved"} while a show is running.`);
      }
    }
  }
  for (const sc of diff.sessions) {
    roles.add(ALL_ROLES);
    for (const o of STRUCTURAL_OUTPUTS) outputs.add(o);
    if (live) {
      critical = true;
      reasons.push(`The session “${sc.label}” is ${sc.kind === "added" ? "added" : sc.kind === "removed" ? "removed" : sc.kind === "moved" ? "moved" : "renamed"} while a show is running.`);
    }
  }

  return {
    identical: diff.identical,
    critical,
    reasons: [...new Set(reasons)],
    affectedCues: [...affected.values()],
    roles: [...roles].sort(),
    outputs: [...outputs].sort(),
    counts: diff.summary,
  };
}
