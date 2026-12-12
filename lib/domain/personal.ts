import type { CueMeta, SectionMeta } from "@/lib/domain/cue-fingerprint";
import { callState, nextCallFor, STAGES, stepStatus, type StepStatus, type Assertion, type Assignment, type CallState, type MediaAsset, type NextCall, type Requirement } from "@/lib/domain/requirements";

// What ONE person sees (KF-193, KF-195): their own calls and their own appearances, nothing about anyone else. Pure.

export interface MyCall extends NextCall {
  requirementTitle: string;
  stateLabelKey: CallState;
}

export interface MyAppearance {
  requirementId: string;
  assignmentId: string;
  cueId: string | null;
  cueTitle: string;
  /** Set when the appearance is for a whole section of a show rather than one cue. */
  sectionLabel: string | null;
  showLabel: string | null;
  start: string | null;
  stage: string | null;
  mic: string | null;
  escort: string | null;
  /** Where they wait, what comes just before, and the directions meant for the presenter (KF-198, 199). Never caller notes. */
  holding: string | null;
  transition: string | null;
  directions: string | null;
  scriptVersion: string | null;
  media: { name: string; version: number; approved: boolean } | null;
  /** Backstage steps that are done NOW, in order (the same evidence rules as readiness: a withdrawn, flagged, out-of-date or replaced step is not here). */
  stepsDone: string[];
  /** Steps that were confirmed but no longer count, with why; shown as history, never as done. */
  stepsNotCurrent: { stage: string; state: StepStatus["state"]; why: string | null }[];
}

export interface PersonalView {
  linked: boolean;
  next: NextCall | null;
  calls: NextCall[];
  appearances: MyAppearance[];
}

export function personalView(input: {
  myPersonIds: readonly string[];
  requirements: readonly Requirement[];
  assignments: readonly Assignment[];
  assertions: readonly Assertion[];
  media: readonly MediaAsset[];
  cues: Readonly<Record<string, CueMeta>>;
  /** Current cue fingerprints, for the "the cue changed" rule. */
  cueFingerprints?: Readonly<Record<string, string | undefined>>;
  /** Sections of the plan now, so an appearance for a section can say which section and show. */
  sections?: Readonly<Record<string, SectionMeta>>;
  nowMs: number;
}): PersonalView {
  if (input.myPersonIds.length === 0) return { linked: false, next: null, calls: [], appearances: [] };
  const mine = new Set(input.myPersonIds);
  const reqById = new Map(input.requirements.filter((r) => !r.removedAt).map((r) => [r.id, r]));
  const pairs = input.assignments
    .filter((a) => !a.removedAt && a.personId && mine.has(a.personId) && reqById.has(a.requirementId))
    .map((assignment) => ({ assignment, requirement: reqById.get(assignment.requirementId)! }));
  const callable = pairs.filter((p) => p.assignment.callTime || p.assignment.invitedAt || p.assignment.issuedVersion !== null);
  const calls = callable
    .map((p) => nextCallFor([p], input.nowMs))
    .filter((c): c is NextCall => c !== null)
    .sort((a, b) => (a.callTime ? Date.parse(a.callTime) : Infinity) - (b.callTime ? Date.parse(b.callTime) : Infinity));
  const media = new Map(input.media.map((m) => [m.id, m]));
  const appearances: MyAppearance[] = pairs
    .filter((p) => p.requirement.kind === "person")
    .map((p) => {
      const cue = p.requirement.scope.level === "cue" && p.requirement.scope.id ? input.cues[p.requirement.scope.id] : undefined;
      const sec = p.requirement.scope.level === "section" && p.requirement.scope.id ? input.sections?.[p.requirement.scope.id] : undefined;
      const asset = p.requirement.mediaAssetId ? media.get(p.requirement.mediaAssetId) : undefined;
      const ctx = { nowMs: input.nowMs, planVersion: null, cueFingerprints: input.cueFingerprints ?? {}, media: media as ReadonlyMap<string, MediaAsset> };
      const status = STAGES.person.map((stage) => ({ stage, st: stepStatus(p.requirement, input.assignments.filter((a) => a.requirementId === p.requirement.id), input.assertions, stage, ctx) }));
      return {
        requirementId: p.requirement.id,
        assignmentId: p.assignment.id,
        cueId: cue?.id ?? null,
        cueTitle: cue?.title ?? p.requirement.title,
        sectionLabel: sec?.label ?? null,
        showLabel: cue?.showLabel ?? sec?.showLabel ?? null,
        start: cue?.start ?? (sec ? (input.cues[sec.activeCueIds[0] ?? ""]?.start ?? p.requirement.windowStart) : p.requirement.windowStart),
        stage: p.requirement.details.stage ?? p.requirement.location,
        mic: p.requirement.details.mic ?? (cue ? (cue.mic ? "Mic needed (from the cue)" : null) : null),
        escort: p.requirement.details.escort ?? null,
        holding: p.requirement.details.holding ?? null,
        transition: p.requirement.details.transition ?? null,
        directions: p.requirement.details.directions ?? null,
        scriptVersion: p.requirement.details.scriptVersion ?? null,
        media: asset && !asset.removedAt ? { name: asset.name, version: asset.version, approved: asset.approval === "approved" && asset.approvedForVersion === asset.version } : null,
        stepsDone: status.filter((x) => x.st.state === "done").map((x) => x.stage),
        stepsNotCurrent: status.filter((x) => x.st.state === "stale" || x.st.state === "flagged" || (x.st.state === "none" && x.st.why)).map((x) => ({ stage: x.stage, state: x.st.state, why: x.st.why })),
      };
    })
    .sort((a, b) => (a.start ? Date.parse(a.start) : Infinity) - (b.start ? Date.parse(b.start) : Infinity));
  return { linked: true, next: calls[0] ?? null, calls, appearances };
}

export { callState };
