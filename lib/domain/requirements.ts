// The ONE requirements / readiness model (inventory KF-160..KF-167, KF-174..177, KF-193..196, KF-206..209, KF-227..229).
//
// A REQUIREMENT says what the show needs (a person, a role slot with headcount, a resource, a media file, a space, a document),
// scoped to the event, a show or a cue, with an accountable owner and a criticality. It says nothing about whether the need is met.
//
// An ASSIGNMENT is whatever fills it: a named person, an item, a hand-entered or externally sourced thing. An assignment is a fact
// about booking, never about readiness.
//
// An ASSERTION is a person's statement about a stage ("tested ready", "checked in", "flagged"), append-only, with actor, time and the
// plan/asset identity it was made against. Readiness is DERIVED from assertions; nothing stores a status flag that could go green by
// accident. Screens never keep their own status: they call evaluateRequirement.
//
// States are deliberately distinct and never collapsed:
//   unknown     cannot be determined (an outside source that was never read, or one that says it does not know)
//   needed      required and nothing is assigned
//   short       some assigned, fewer than required
//   assigned    filled, but nobody has confirmed the required stage
//   ready       the required stage was confirmed, by a named person, and the evidence is still current
//   stale       it WAS confirmed, but the evidence is old, or the cue / file changed afterwards, or the source moved on
//   flagged     someone raised a problem and nobody has confirmed since
//   overridden  an authorised person accepted a known exception, with a reason. This is NOT readiness and NOT a safety approval.

export const REQUIREMENT_KINDS = ["person", "role", "resource", "media", "space", "document"] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
export const CRITICALITIES = ["critical", "important", "optional"] as const;
export type Criticality = (typeof CRITICALITIES)[number];
export type ScopeLevel = "event" | "show" | "section" | "cue";

export interface RequirementScope {
  level: ScopeLevel;
  /** The show (session), section (partition) or cue (program) id; null for the whole event. */
  id: string | null;
}

export interface SourceInfo {
  /** Where the value comes from: a system name, or null = entered by hand in KramFlow. */
  system: string | null;
  ref: string | null;
  /** Link to the authoritative record. */
  url: string | null;
  /** When KramFlow last read it successfully. null with a system set = never synced. */
  syncedAt: string | null;
  /** When the source says its own record last changed. */
  updatedAt: string | null;
  /** The source reports that it does not know. */
  unknown: boolean;
}

export interface Requirement {
  id: string;
  eventId: string;
  kind: RequirementKind;
  scope: RequirementScope;
  title: string;
  quantity: number;
  windowStart: string | null;
  windowEnd: string | null;
  location: string | null;
  criticality: Criticality;
  department: string | null;
  ownerName: string | null;
  ownerUserId: string | null;
  /** Minutes after which a confirmation no longer counts as current. null = the default. */
  staleAfterMinutes: number | null;
  /** The stage whose confirmation makes it ready. null = the default for the kind. */
  requiredStage: string | null;
  mediaAssetId: string | null;
  /** Small kind-specific facts (stage, mic, escort, script version, resource type). Never contact details. */
  details: Record<string, string>;
  source: SourceInfo;
  version: number;
  createdAt: string;
  updatedAt: string;
  removedAt: string | null;
}

export const ASSIGNMENT_MODES = ["internal", "manual", "external"] as const;
export type AssignmentMode = (typeof ASSIGNMENT_MODES)[number];

export interface Assignment {
  id: string;
  eventId: string;
  requirementId: string;
  /** What fills the need: a person's name, an item, "Hire from X". */
  label: string;
  personId: string | null;
  mode: AssignmentMode;
  source: SourceInfo;
  // call information (people and role slots)
  callTime: string | null;
  callLocation: string | null;
  releaseTime: string | null;
  /** Increases whenever call time, location or release changes. */
  callVersion: number;
  invitedAt: string | null;
  response: "accepted" | "declined" | null;
  respondedAt: string | null;
  /** The callVersion that was last issued as final, and when. */
  issuedVersion: number | null;
  issuedAt: string | null;
  acknowledgedVersion: number | null;
  acknowledgedAt: string | null;
  version: number;
  createdAt: string;
  removedAt: string | null;
}

export const OUTCOMES = ["confirmed", "flagged", "override", "withdrawn"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface Assertion {
  id: string;
  eventId: string;
  requirementId: string;
  /** The assignment the statement is about (a specific person or item), or null = the requirement as a whole. */
  assignmentId: string | null;
  stage: string;
  outcome: Outcome;
  actorUserId: string | null;
  actorName: string;
  at: string;
  /** The issued plan version number current when it was made, and a fingerprint of the cue it concerns. */
  planVersion: number | null;
  cueFingerprint: string | null;
  /** The media file version it was made against. */
  assetVersion: number | null;
  note: string | null;
  /** For an override: the reason is required and an expiry is optional. */
  expiresAt: string | null;
  /** An assignment-bound statement: the identity (person/item) of that assignment when it was made. A replaced person does not inherit it. */
  assignmentIdentity: string | null;
  /**
   * A whole-requirement confirmation: exactly which assignments (id -> identity) were in place when it was made. It covers those and ONLY those: a
   * later or replaced assignment is not covered. null on anything but a whole-requirement confirmation.
   */
  covers: Record<string, string> | null;
}

export interface MediaAsset {
  id: string;
  eventId: string;
  name: string;
  kind: "video" | "audio" | "slides" | "image" | "document" | "other";
  version: number;
  approval: "unreviewed" | "approved" | "rejected";
  approvedForVersion: number | null;
  approvedByName: string | null;
  approvedAt: string | null;
  /** null = never checked. */
  accessible: boolean | null;
  accessibleCheckedAt: string | null;
  /** Link to the authoritative copy. KramFlow stores the reference, not the file. */
  locationUrl: string | null;
  essential: boolean;
  fallbackCachedAt: string | null;
  fallbackVersion: number | null;
  replacedAt: string | null;
  removedAt: string | null;
  updatedAt: string;
}

// ---- Stages -------------------------------------------------------------------------------------------------------------------------
export const STAGES: Record<RequirementKind, readonly string[]> = {
  role: ["checked_in"],
  person: ["checked_in", "briefed", "mic_ready", "at_standby", "on_stage", "done"],
  resource: ["allocated", "packed", "delivered", "present", "tested_ready"],
  media: ["approved", "accessible", "tested_ready"],
  space: ["ready"],
  document: ["ready"],
};
const DEFAULT_REQUIRED: Record<RequirementKind, string> = { role: "checked_in", person: "at_standby", resource: "tested_ready", media: "tested_ready", space: "ready", document: "ready" };
/** Stages only a named specialist (the requirement's owner, or someone holding the specialist capability) may assert. */
export const SPECIALIST_STAGES: ReadonlySet<string> = new Set(["tested_ready", "mic_ready", "approved"]);

export const STAGE_LABEL: Record<string, string> = {
  checked_in: "Checked in", briefed: "Briefed", mic_ready: "Mic ready", at_standby: "At standby", on_stage: "On stage", done: "Done",
  allocated: "Allocated", packed: "Packed", delivered: "Delivered", present: "Present", tested_ready: "Tested and ready",
  approved: "Approved", accessible: "Can be opened", ready: "Ready",
};
export const KIND_LABEL: Record<RequirementKind, string> = { person: "Appearance", role: "Crew role", resource: "Resource", media: "Media", space: "Space", document: "Document" };

export function requiredStage(r: Pick<Requirement, "kind" | "requiredStage">): string {
  return r.requiredStage && STAGES[r.kind].includes(r.requiredStage) ? r.requiredStage : DEFAULT_REQUIRED[r.kind];
}
export function isValidStage(kind: RequirementKind, stage: string): boolean {
  return STAGES[kind].includes(stage);
}

// ---- Time helpers -------------------------------------------------------------------------------------------------------------------
export const DEFAULT_STALE_MINUTES = 24 * 60;
/** An outside source not read for this long no longer counts as current. */
export const SOURCE_STALE_MINUTES = 24 * 60;
const MIN = 60_000;
const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

export function ageLabel(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.floor(minutes)} min`;
  const h = minutes / 60;
  if (h < 48) return `${Math.floor(h)} h`;
  return `${Math.floor(h / 24)} days`;
}

// ---- Provenance (KF-208) ------------------------------------------------------------------------------------------------------------
export interface Provenance {
  kind: "manual" | "synced" | "stale-source" | "never-synced" | "source-unknown";
  /** One honest line: where the value comes from and how old it is. */
  label: string;
  ageMinutes: number | null;
  url: string | null;
}

export function provenanceOf(s: SourceInfo, nowMs: number): Provenance {
  if (!s.system) return { kind: "manual", label: "Entered by hand in KramFlow", ageMinutes: null, url: null };
  const base = s.system;
  if (s.unknown) return { kind: "source-unknown", label: `${base} says this is unknown`, ageMinutes: null, url: s.url };
  const synced = ms(s.syncedAt);
  if (synced === null) return { kind: "never-synced", label: `${base}: never read, so the value is unknown`, ageMinutes: null, url: s.url };
  const age = Math.max(0, Math.round((nowMs - synced) / MIN));
  if (age > SOURCE_STALE_MINUTES) return { kind: "stale-source", label: `${base}: last read ${ageLabel(age)} ago, may be out of date`, ageMinutes: age, url: s.url };
  return { kind: "synced", label: `${base}: read ${ageLabel(age)} ago`, ageMinutes: age, url: s.url };
}

// ---- Evaluation ---------------------------------------------------------------------------------------------------------------------
export type ReadinessState = "unknown" | "needed" | "short" | "assigned" | "ready" | "stale" | "flagged" | "overridden";

export const STATE_LABEL: Record<ReadinessState, string> = {
  unknown: "Unknown", needed: "Needed", short: "Short", assigned: "Assigned, not confirmed", ready: "Ready", stale: "Out of date", flagged: "Flagged", overridden: "Accepted exception",
};

export interface EvalContext {
  nowMs: number;
  /** Current issued plan version number, if any. */
  planVersion: number | null;
  /** Current fingerprint per cue id; a confirmation made against another fingerprint is out of date. */
  cueFingerprints: Readonly<Record<string, string | undefined>>;
  media: ReadonlyMap<string, MediaAsset>;
}

export interface Evaluation {
  requirementId: string;
  state: ReadinessState;
  /** What the requirement would be without an override (so an exception never hides the underlying fact). */
  underlying: ReadinessState;
  /** Why, in plain words; the first is the headline. */
  reasons: string[];
  assignedCount: number;
  shortBy: number;
  stageReached: string | null;
  lastConfirmed: { at: string; actorName: string; stage: string; planVersion: number | null } | null;
  flag: Assertion | null;
  override: Assertion | null;
  provenance: Provenance;
  /** The moment the current situation began (flag, last confirmation, or creation): the age of a blocker. */
  sinceMs: number;
}

/**
 * The statements still standing for one requirement: the latest confirmation, flag and override per (stage, assignment). A "withdrawn"
 * statement removes every earlier statement about that stage and assignment (a withdrawn flag is a cleared flag; a withdrawn override
 * ends the exception, stage "override").
 */
function latestByStage(list: readonly Assertion[]): Map<string, Assertion> {
  const sorted = [...list].sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0) || a.id.localeCompare(b.id));
  const m = new Map<string, Assertion>();
  for (const a of sorted) {
    const base = `${a.stage}|${a.assignmentId ?? ""}|`;
    if (a.outcome === "withdrawn") {
      for (const k of [...m.keys()]) if (k.startsWith(base)) m.delete(k);
      continue;
    }
    m.set(base + (a.outcome === "confirmed" ? "c" : a.outcome === "flagged" ? "f" : "o"), a);
  }
  return m;
}

export function activeAssignments(list: readonly Assignment[]): Assignment[] {
  return list.filter((a) => !a.removedAt);
}

/** Who or what an assignment IS (not its call details): a confirmation about one person never carries over to another. */
export function assignmentIdentity(a: Pick<Assignment, "label" | "personId" | "mode" | "source">): string {
  return fingerprint([a.label, a.personId, a.mode, a.source.system, a.source.ref]);
}

const needsAssignmentKind = (k: RequirementKind) => k !== "space" && k !== "document" && k !== "media";

interface StageEvidence {
  /** Targets the stage must hold for: the active assignments (assignment kinds) or the requirement itself. */
  total: number;
  covered: Assignment[];
  /** Targets with no current confirmation. */
  open: Assignment[];
  /** Open targets that WERE confirmed under another identity (replaced person/item). */
  replaced: Assignment[];
  /** Newest effective confirmation among the covered targets. */
  newest: Assertion | null;
  /** Confirmations that are still effective, one per covered target. */
  effective: Assertion[];
  /** A flag raised after the newest effective evidence for what it concerns. */
  flag: Assertion | null;
}

/**
 * Current evidence for ONE stage, by assignment. A statement about assignment a1 covers only a1, and only while a1 is the same person/item;
 * a whole-requirement confirmation covers exactly the assignments recorded in it. A flag is cleared only by a newer confirmation of what it is
 * about (its own assignment, or every target for a whole-requirement flag), or by being withdrawn.
 */
export function stageEvidence(r: Pick<Requirement, "kind" | "id">, stage: string, targets: readonly Assignment[], live: readonly Assertion[], opts: { anyStageFlags?: boolean } = {}): StageEvidence {
  const perTarget = needsAssignmentKind(r.kind);
  const confirms = live.filter((a) => a.outcome === "confirmed" && a.stage === stage);
  const flags = live.filter((a) => a.outcome === "flagged" && (opts.anyStageFlags ? true : a.stage === stage));
  const covered: Assignment[] = [];
  const open: Assignment[] = [];
  const replaced: Assignment[] = [];
  const effective: Assertion[] = [];
  const byTarget = new Map<string, Assertion | null>();
  const atOf = (a: Assertion | null) => (a ? Date.parse(a.at) || 0 : 0);
  if (!perTarget) {
    const whole = confirms.filter((c) => c.assignmentId === null).sort((x, y) => atOf(y) - atOf(x))[0] ?? null;
    if (whole) effective.push(whole);
    const f = flags.filter((x) => x.assignmentId === null).sort((x, y) => atOf(y) - atOf(x))[0] ?? null;
    return { total: 1, covered: [], open: [], replaced: [], newest: whole, effective, flag: f && atOf(f) >= atOf(whole) ? f : null };
  }
  for (const t of targets) {
    const id = assignmentIdentity(t);
    const mine = confirms
      .filter((c) => (c.assignmentId === t.id && c.assignmentIdentity === id) || (c.assignmentId === null && c.covers?.[t.id] === id))
      .sort((x, y) => atOf(y) - atOf(x))[0] ?? null;
    byTarget.set(t.id, mine);
    if (mine) {
      covered.push(t);
      if (!effective.includes(mine)) effective.push(mine);
    } else {
      open.push(t);
      if (confirms.some((c) => (c.assignmentId === t.id && c.assignmentIdentity !== id) || (c.assignmentId === null && c.covers?.[t.id] !== undefined && c.covers[t.id] !== id))) replaced.push(t);
    }
  }
  const newest = [...effective].sort((x, y) => atOf(y) - atOf(x))[0] ?? null;
  let flag: Assertion | null = null;
  for (const f of [...flags].sort((x, y) => atOf(y) - atOf(x))) {
    if (f.assignmentId !== null) {
      const t = targets.find((x) => x.id === f.assignmentId);
      if (!t) continue; // about a removed assignment
      if (atOf(byTarget.get(t.id) ?? null) > atOf(f)) continue; // cleared by a newer confirmation of that assignment
    } else {
      const allNewer = targets.length > 0 && targets.every((t) => atOf(byTarget.get(t.id) ?? null) > atOf(f));
      if (allNewer) continue;
    }
    flag = f;
    break;
  }
  return { total: targets.length, covered, open, replaced, newest, effective, flag };
}

/** Why confirmations that exist are no longer current (empty = current). One reason per cause. */
export function stalenessReasons(r: Requirement, effective: readonly Assertion[], ctx: EvalContext, media: MediaAsset | null): string[] {
  const why: string[] = [];
  const staleMin = r.staleAfterMinutes ?? DEFAULT_STALE_MINUTES;
  // A cue's fingerprint is what the cue says; a section's is its label plus every member cue and what each says, so moving a cue in or out of the
  // section, or editing a member, makes an earlier confirmation out of date instead of letting it carry over silently.
  const cueId = r.scope.level === "cue" || r.scope.level === "section" ? r.scope.id : null;
  const changedWhat = r.scope.level === "section" ? "The section changed after this was confirmed" : "The cue changed after this was confirmed";
  const fpNow = cueId ? ctx.cueFingerprints[cueId] : undefined;
  const add = (t: string) => why.includes(t) || why.push(t);
  for (const c of effective) {
    const at = ms(c.at) ?? 0;
    const ageMin = Math.max(0, (ctx.nowMs - at) / MIN);
    if (ageMin > staleMin) add(`Last confirmed ${ageLabel(ageMin)} ago by ${c.actorName}`);
    if (cueId && c.cueFingerprint && fpNow && c.cueFingerprint !== fpNow) add(changedWhat);
    if (r.kind === "media" && media) {
      if (c.assetVersion !== null && c.assetVersion !== media.version) add(`The file was replaced (confirmed on version ${c.assetVersion}, now ${media.version})`);
      else if (c.assetVersion === null) add("Confirmed without recording which file version");
    }
    const srcUpdated = ms(r.source.updatedAt);
    if (srcUpdated !== null && srcUpdated > at) add(`${r.source.system ?? "The source"} changed after this was confirmed`);
  }
  if (r.kind === "media" && media && (media.approval !== "approved" || media.approvedForVersion !== media.version)) add(media.approval === "rejected" ? "The file was rejected" : "The current file version is not approved");
  return why;
}

export function evaluateRequirement(r: Requirement, assignmentsIn: readonly Assignment[], assertionsIn: readonly Assertion[], ctx: EvalContext): Evaluation {
  const assignments = activeAssignments(assignmentsIn.filter((a) => a.requirementId === r.id));
  const assertions = assertionsIn.filter((a) => a.requirementId === r.id);
  const required = requiredStage(r);
  const reasons: string[] = [];
  const provenance = provenanceOf(r.source, ctx.nowMs);
  const created = ms(r.createdAt) ?? ctx.nowMs;

  // Withdrawn statements remove the statements they refer to: the latest per stage, assignment and class, minus those ended by a withdrawal.
  const live = [...latestByStage(assertions).values()];

  const needsAssignment = needsAssignmentKind(r.kind);
  const media = r.kind === "media" && r.mediaAssetId ? ctx.media.get(r.mediaAssetId) ?? null : null;
  const mediaLive = media && !media.removedAt ? media : null;
  let assignedCount = assignments.length;
  if (r.kind === "media") assignedCount = mediaLive ? 1 : 0;
  if (!needsAssignment && r.kind !== "media") assignedCount = Math.max(r.quantity, 1);
  const shortBy = Math.max(0, r.quantity - assignedCount);

  const override = live.filter((a) => a.outcome === "override" && a.assignmentId === null && (ms(a.expiresAt) === null || (ms(a.expiresAt) as number) > ctx.nowMs)).sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0))[0] ?? null;
  const ev = stageEvidence(r, required, assignments, live, { anyStageFlags: true });
  const activeFlag = ev.flag;
  const lastConfirm = ev.newest;

  let stageReached: string | null = null;
  for (const st of STAGES[r.kind]) {
    const e = stageEvidence(r, st, assignments, live);
    if (needsAssignment ? e.covered.length > 0 : e.newest !== null) stageReached = st;
  }

  let underlying: ReadinessState;
  let since = created;
  const sourceUnknown = provenance.kind === "never-synced" || provenance.kind === "source-unknown";
  const mediaBroken = r.kind === "media" && mediaLive && mediaLive.accessible === false;
  const fullyCovered = needsAssignment ? ev.open.length === 0 && assignments.length > 0 : ev.newest !== null;
  if (activeFlag) {
    underlying = "flagged";
    since = ms(activeFlag.at) ?? since;
    const who = activeFlag.assignmentId ? assignments.find((a) => a.id === activeFlag.assignmentId)?.label : null;
    reasons.push(`${activeFlag.actorName} flagged ${who ? who : "this"}${activeFlag.note ? `: ${activeFlag.note}` : ""}`);
  } else if (mediaBroken) {
    underlying = "flagged";
    reasons.push(`"${mediaLive!.name}" can't be opened`);
    since = ms(mediaLive!.accessibleCheckedAt) ?? since;
  } else if (sourceUnknown && (!lastConfirm || (ms(lastConfirm.at) ?? 0) <= (ms(r.source.syncedAt) ?? 0))) {
    underlying = "unknown";
    reasons.push(provenance.label);
  } else if (r.kind === "media" && !mediaLive) {
    underlying = "needed";
    reasons.push(media?.removedAt ? "The linked file was removed" : "No file is linked yet");
  } else if (needsAssignment && assignedCount === 0) {
    underlying = "needed";
    reasons.push(r.quantity > 1 ? `Nobody assigned (${r.quantity} needed)` : "Nobody assigned");
  } else if (needsAssignment && shortBy > 0) {
    underlying = "short";
    reasons.push(`${assignedCount} of ${r.quantity} assigned: ${shortBy} still needed`);
  } else if (!fullyCovered && !needsAssignment && r.kind !== "media") {
    // A space or a document has nobody to assign: until someone confirms it, it is simply still needed.
    underlying = "needed";
    reasons.push(`Nobody has confirmed "${STAGE_LABEL[required]}"`);
  } else if (!fullyCovered) {
    if (needsAssignment && ev.replaced.length > 0) {
      underlying = "stale";
      reasons.push(`${ev.replaced.map((a) => a.label).join(", ")} replaced someone who was confirmed: "${STAGE_LABEL[required]}" is not confirmed for the replacement`);
    } else {
      underlying = "assigned";
      if (needsAssignment && ev.covered.length > 0) reasons.push(`${ev.covered.length} of ${assignments.length} confirmed "${STAGE_LABEL[required]}"; not yet confirmed: ${ev.open.map((a) => a.label).join(", ")}`);
      else reasons.push(r.kind === "media" ? (mediaLive && mediaLive.approval !== "approved" ? "The file exists but is not approved" : `Nobody has confirmed "${STAGE_LABEL[required]}"`) : `Nobody has confirmed "${STAGE_LABEL[required]}"`);
    }
  } else {
    const why = stalenessReasons(r, ev.effective, ctx, mediaLive);
    if (why.length) {
      underlying = "stale";
      reasons.push(...why);
      since = Math.min(...ev.effective.map((c) => ms(c.at) ?? ctx.nowMs));
    } else {
      underlying = "ready";
      const c = lastConfirm!;
      const age = Math.max(0, (ctx.nowMs - (ms(c.at) ?? 0)) / MIN);
      reasons.push(needsAssignment && assignments.length > 1 ? `${STAGE_LABEL[required]}: all ${assignments.length} confirmed, latest by ${c.actorName} ${ageLabel(age)} ago` : `${STAGE_LABEL[required]}: confirmed by ${c.actorName} ${ageLabel(age)} ago`);
      since = Math.min(...ev.effective.map((x) => ms(x.at) ?? ctx.nowMs));
    }
  }

  const state: ReadinessState = override ? "overridden" : underlying;
  if (override) reasons.unshift(`Accepted by ${override.actorName}: ${override.note ?? "no reason recorded"}. Underlying state: ${STATE_LABEL[underlying]}.`);
  return {
    requirementId: r.id,
    state,
    underlying,
    reasons,
    assignedCount,
    shortBy,
    stageReached,
    lastConfirmed: lastConfirm ? { at: lastConfirm.at, actorName: lastConfirm.actorName, stage: lastConfirm.stage, planVersion: lastConfirm.planVersion } : null,
    flag: activeFlag,
    override,
    provenance,
    sinceMs: since,
  };
}

/** One backstage step as it stands NOW (the same evidence rules as readiness): done, out of date, flagged, or not done; history stays in the statement list. */
export type StepStatus = { state: "done" | "stale" | "flagged" | "none"; by: string | null; at: string | null; why: string | null };
export function stepStatus(r: Requirement, assignmentsIn: readonly Assignment[], assertionsIn: readonly Assertion[], stage: string, ctx: EvalContext): StepStatus {
  const assignments = activeAssignments(assignmentsIn.filter((a) => a.requirementId === r.id));
  const live = [...latestByStage(assertionsIn.filter((a) => a.requirementId === r.id)).values()];
  const ev = stageEvidence(r, stage, assignments, live);
  if (ev.flag) return { state: "flagged", by: ev.flag.actorName, at: ev.flag.at, why: ev.flag.note };
  const complete = needsAssignmentKind(r.kind) ? ev.open.length === 0 && assignments.length > 0 : ev.newest !== null;
  if (!complete || !ev.newest) return { state: "none", by: null, at: null, why: ev.replaced.length ? "The person changed after this was confirmed" : null };
  const media = r.kind === "media" && r.mediaAssetId ? ctx.media.get(r.mediaAssetId) ?? null : null;
  const why = stalenessReasons(r, ev.effective, ctx, media && !media.removedAt ? media : null);
  return why.length ? { state: "stale", by: ev.newest.actorName, at: ev.newest.at, why: why[0] } : { state: "done", by: ev.newest.actorName, at: ev.newest.at, why: null };
}

// ---- Blockers (KF-163) --------------------------------------------------------------------------------------------------------------
export interface Blocker {
  requirementId: string;
  title: string;
  kind: RequirementKind;
  criticality: Criticality;
  state: ReadinessState;
  /** Cause in a sentence. */
  cause: string;
  /** The cue(s) it affects, by id. Empty = the whole event or show. */
  cueIds: string[];
  scope: RequirementScope;
  owner: string | null;
  ageMinutes: number;
  /** The most recent statement about it, or null = nobody has said anything. */
  evidence: string | null;
  nextAction: string;
}

const ACTION: Record<ReadinessState, string> = {
  unknown: "Check the source or confirm it by hand",
  needed: "Assign someone or something",
  short: "Fill the remaining places",
  assigned: "Confirm it, or flag a problem",
  ready: "",
  stale: "Re-confirm it",
  flagged: "Resolve the problem, then confirm it",
  overridden: "",
};

/** A requirement blocks when it is critical and is neither ready nor knowingly accepted. */
export function isBlocking(r: Requirement, e: Evaluation): boolean {
  return r.criticality === "critical" && e.state !== "ready" && e.state !== "overridden";
}

export function explainBlocker(r: Requirement, e: Evaluation, assertions: readonly Assertion[], nowMs: number, memberCueIds?: readonly string[]): Blocker {
  const mine = assertions.filter((a) => a.requirementId === r.id).sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0));
  const last = mine[0];
  return {
    requirementId: r.id,
    title: r.title,
    kind: r.kind,
    criticality: r.criticality,
    state: e.state,
    cause: e.reasons[0] ?? STATE_LABEL[e.state],
    cueIds: r.scope.level === "cue" && r.scope.id ? [r.scope.id] : r.scope.level === "section" ? [...(memberCueIds ?? [])] : [],
    scope: r.scope,
    owner: r.ownerName,
    ageMinutes: Math.max(0, Math.round((nowMs - e.sinceMs) / MIN)),
    evidence: last ? `${last.actorName} ${last.outcome === "confirmed" ? "confirmed" : last.outcome === "flagged" ? "flagged" : last.outcome} "${STAGE_LABEL[last.stage] ?? last.stage}" ${ageLabel((nowMs - (ms(last.at) ?? nowMs)) / MIN)} ago` : null,
    nextAction: ACTION[e.state] + (r.ownerName ? ` (${r.ownerName})` : r.kind === "role" || r.kind === "person" ? "" : " (no owner named)"),
  };
}

export interface Summary {
  counts: Record<ReadinessState, number>;
  critical: { total: number; ready: number; overridden: number; blocking: number };
  /** True only when every critical requirement is ready or knowingly accepted AND there is at least one critical requirement recorded. */
  allCriticalCovered: boolean;
  recorded: number;
}

export function summarize(reqs: readonly Requirement[], evals: ReadonlyMap<string, Evaluation>): Summary {
  const counts: Record<ReadinessState, number> = { unknown: 0, needed: 0, short: 0, assigned: 0, ready: 0, stale: 0, flagged: 0, overridden: 0 };
  let total = 0, ready = 0, overridden = 0, blocking = 0;
  for (const r of reqs) {
    if (r.removedAt) continue;
    const e = evals.get(r.id);
    if (!e) continue;
    counts[e.state]++;
    if (r.criticality === "critical") {
      total++;
      if (e.state === "ready") ready++;
      else if (e.state === "overridden") overridden++;
      else blocking++;
    }
  }
  return { counts, critical: { total, ready, overridden, blocking }, allCriticalCovered: total > 0 && blocking === 0, recorded: reqs.filter((r) => !r.removedAt).length };
}

// ---- Who may assert (KF-165, KF-167) ------------------------------------------------------------------------------------------------
export interface AssertCaps {
  userId: string;
  canAssert: boolean;
  canAssertSpecialist: boolean;
  canOverride: boolean;
}

export type AssertDecision = { ok: true } | { ok: false; code: "capability_required" | "specialist_required" | "override_required" | "reason_required" | "invalid_stage"; error: string };

export function mayAssert(req: Pick<Requirement, "kind" | "ownerUserId">, stage: string, outcome: Outcome, note: string | null, caps: AssertCaps): AssertDecision {
  if (outcome === "withdrawn" && stage === "override") {
    // Ending an accepted exception is as restricted as granting it.
    return caps.canOverride ? { ok: true } : { ok: false, code: "override_required", error: "Only someone authorised to accept exceptions can end one." };
  }
  if (outcome === "override") {
    if (!caps.canOverride) return { ok: false, code: "override_required", error: "Only someone authorised to accept exceptions can do that." };
    if (!note || note.trim().length < 3) return { ok: false, code: "reason_required", error: "Say why this exception is accepted." };
    return { ok: true };
  }
  if (outcome !== "withdrawn" && !(req.kind in STAGES && (stage === "any" || isValidStage(req.kind, stage)))) {
    return { ok: false, code: "invalid_stage", error: "That step doesn't apply to this kind of requirement." };
  }
  if (outcome === "flagged") {
    if (!caps.canAssert && req.ownerUserId !== caps.userId) return { ok: false, code: "capability_required", error: "You can't raise a flag on this." };
    if (!note || note.trim().length < 3) return { ok: false, code: "reason_required", error: "Say what the problem is." };
    return { ok: true };
  }
  // confirm / withdraw
  const isOwner = req.ownerUserId !== null && req.ownerUserId === caps.userId;
  if (SPECIALIST_STAGES.has(stage)) {
    return caps.canAssertSpecialist || isOwner ? { ok: true } : { ok: false, code: "specialist_required", error: "Only the named owner or a specialist can confirm that step." };
  }
  return caps.canAssert || isOwner ? { ok: true } : { ok: false, code: "capability_required", error: "You can't confirm this." };
}

// ---- Upcoming-show focus (KF-166) ---------------------------------------------------------------------------------------------------
export interface FocusInput {
  /** Cue order numbers by id for the live show. */
  orderById: Readonly<Record<string, number>>;
  /** The order of the current cue; null = not started. */
  currentOrder: number | null;
  /** The cue ids that are in the show being run. */
  showCueIds: ReadonlySet<string>;
  /** Show id being run. */
  showId: string | null;
}
export interface Focus {
  /** Current cue and the two after it. */
  imminent: Blocker[];
  /** Later cues in this show. */
  later: Blocker[];
  /** Whole-event or whole-show needs. */
  general: Blocker[];
  /** Blockers in other shows, shown only on demand. */
  elsewhere: Blocker[];
}

export function focusBlockers(blockers: readonly Blocker[], f: FocusInput): Focus {
  const out: Focus = { imminent: [], later: [], general: [], elsewhere: [] };
  const first = f.currentOrder ?? 0;
  for (const b of blockers) {
    if (b.cueIds.length === 0) {
      if (b.scope.level === "show" && f.showId && b.scope.id !== f.showId) out.elsewhere.push(b);
      else out.general.push(b);
      continue;
    }
    const inShow = b.cueIds.some((c) => f.showCueIds.has(c));
    if (!inShow) {
      out.elsewhere.push(b);
      continue;
    }
    const near = b.cueIds.some((c) => {
      const o = f.orderById[c];
      return o !== undefined && o >= first && o <= first + 2;
    });
    (near ? out.imminent : out.later).push(b);
  }
  const key = (b: Blocker) => Math.min(...b.cueIds.map((c) => f.orderById[c] ?? 9999), 9999);
  const bySeverity = (a: Blocker, b: Blocker) => key(a) - key(b) || b.ageMinutes - a.ageMinutes || a.title.localeCompare(b.title);
  for (const k of ["imminent", "later", "general", "elsewhere"] as const) out[k].sort(bySeverity);
  return out;
}

// ---- Crew roles (KF-174, KF-175) ----------------------------------------------------------------------------------------------------
export interface RoleSlotView {
  requirementId: string;
  department: string;
  role: string;
  required: number;
  filled: number;
  unfilled: number;
  names: string[];
  leadName: string | null;
}

/** One row per role slot. Names never add up to coverage on their own: coverage is filled-versus-required. */
export function crewSlots(reqs: readonly Requirement[], assignments: readonly Assignment[]): RoleSlotView[] {
  return reqs
    .filter((r) => r.kind === "role" && !r.removedAt)
    .map((r) => {
      const a = activeAssignments(assignments.filter((x) => x.requirementId === r.id));
      return {
        requirementId: r.id,
        department: r.department ?? "General",
        role: r.title,
        required: r.quantity,
        filled: Math.min(a.length, r.quantity),
        unfilled: Math.max(0, r.quantity - a.length),
        names: a.map((x) => x.label),
        leadName: r.ownerName,
      };
    })
    .sort((x, y) => x.department.localeCompare(y.department) || x.role.localeCompare(y.role));
}

// ---- Calls (KF-176, KF-177) ---------------------------------------------------------------------------------------------------------
export type CallState = "draft" | "invited" | "declined" | "accepted" | "needs-reissue" | "issued" | "acknowledged" | "reack-needed";

export function callState(a: Assignment): CallState {
  if (a.response === "declined") return "declined";
  if (a.issuedVersion !== null) {
    if (a.issuedVersion < a.callVersion) return "needs-reissue";
    if (a.acknowledgedVersion === null) return "issued";
    return a.acknowledgedVersion >= a.issuedVersion ? "acknowledged" : "reack-needed";
  }
  if (a.response === "accepted") return "accepted";
  if (a.invitedAt) return "invited";
  return "draft";
}

export const CALL_LABEL: Record<CallState, string> = {
  draft: "Not invited yet", invited: "Invited, no answer yet", declined: "Declined", accepted: "Accepted, final call not issued", "needs-reissue": "Call changed since it was issued",
  issued: "Final call issued, not acknowledged", acknowledged: "Acknowledged the latest call", "reack-needed": "Call changed, acknowledgement needed again",
};

/** Which response is still missing, and from whom. */
export function responseNeeded(a: Assignment): string | null {
  switch (callState(a)) {
    case "draft": return "Invite them.";
    case "invited": return `Waiting for ${a.label} to accept or decline.`;
    case "declined": return `${a.label} declined: assign someone else.`;
    case "accepted": return "Issue the final call.";
    case "needs-reissue": return "Issue the changed call.";
    case "issued": return `Waiting for ${a.label} to acknowledge the final call.`;
    case "reack-needed": return `Waiting for ${a.label} to acknowledge the changed call.`;
    default: return null;
  }
}

// ---- Personal next call (KF-193) ----------------------------------------------------------------------------------------------------
export interface NextCall {
  assignmentId: string;
  requirementId: string;
  role: string;
  department: string | null;
  callTime: string | null;
  callLocation: string | null;
  releaseTime: string | null;
  state: CallState;
  /** The response this person still owes, or null. */
  responseOwed: "accept" | "acknowledge" | null;
  /** Change since they last acknowledged, in words. */
  change: string | null;
}

export function nextCallFor(mine: readonly { assignment: Assignment; requirement: Requirement }[], nowMs: number): NextCall | null {
  const live = mine.filter((m) => !m.assignment.removedAt && !m.requirement.removedAt && m.assignment.response !== "declined");
  if (live.length === 0) return null;
  const upcoming = live
    .map((m) => ({ m, t: ms(m.assignment.callTime) }))
    // releaseTime in the past: finished. A call with no time sorts last.
    .filter((x) => { const rel = ms(x.m.assignment.releaseTime); return rel === null || rel >= nowMs; })
    .sort((x, y) => (x.t ?? Number.MAX_SAFE_INTEGER) - (y.t ?? Number.MAX_SAFE_INTEGER));
  const pick = upcoming[0]?.m;
  if (!pick) return null;
  const a = pick.assignment;
  const st = callState(a);
  const owed: NextCall["responseOwed"] = st === "invited" ? "accept" : st === "issued" || st === "reack-needed" ? "acknowledge" : null;
  const change = st === "reack-needed" || st === "needs-reissue" ? "The call changed since you last saw it." : null;
  return { assignmentId: a.id, requirementId: pick.requirement.id, role: pick.requirement.title, department: pick.requirement.department, callTime: a.callTime, callLocation: a.callLocation, releaseTime: a.releaseTime, state: st, responseOwed: owed, change };
}

// ---- Media (KF-227, KF-228, KF-229) -------------------------------------------------------------------------------------------------
export type MediaIssue = "absent" | "removed" | "unapproved" | "rejected" | "replaced" | "inaccessible" | "unchecked";
export interface MediaStatus {
  exists: boolean;
  approved: boolean;
  /** Approval is for an older version than the current file. */
  changedSinceApproval: boolean;
  issues: MediaIssue[];
  summary: string;
}

export function mediaStatus(asset: MediaAsset | null | undefined): MediaStatus {
  if (!asset) return { exists: false, approved: false, changedSinceApproval: false, issues: ["absent"], summary: "No file is linked" };
  if (asset.removedAt) return { exists: false, approved: false, changedSinceApproval: false, issues: ["removed"], summary: "The file was removed" };
  const issues: MediaIssue[] = [];
  const approvedNow = asset.approval === "approved" && asset.approvedForVersion === asset.version;
  const changed = asset.approvedForVersion !== null && asset.approvedForVersion < asset.version;
  if (asset.approval === "rejected") issues.push("rejected");
  else if (changed) issues.push("replaced");
  else if (!approvedNow) issues.push("unapproved");
  if (asset.accessible === false) issues.push("inaccessible");
  if (asset.accessible === null) issues.push("unchecked");
  const summary = issues.length === 0 ? `Version ${asset.version}: approved and can be opened` : issues.map((i) => ({
    absent: "No file is linked", removed: "The file was removed", unapproved: `Version ${asset.version} exists but is not approved`, rejected: `Version ${asset.version} was rejected`,
    replaced: `Replaced: approved was version ${asset.approvedForVersion}, the file is now version ${asset.version}`, inaccessible: "The file can't be opened", unchecked: "Nobody has checked that the file opens",
  }[i])).join(". ");
  return { exists: true, approved: approvedNow, changedSinceApproval: changed, issues, summary };
}

export interface FallbackItem {
  assetId: string;
  name: string;
  version: number;
  /** Version held for fallback, and how old that copy is. */
  cachedVersion: number | null;
  cachedAgeMinutes: number | null;
  /** The cached copy is not the current version, or there is none. */
  state: "current" | "behind" | "missing";
  url: string | null;
}

export function fallbackPacket(assets: readonly MediaAsset[], nowMs: number): FallbackItem[] {
  return assets
    .filter((a) => a.essential && !a.removedAt)
    .map((a) => {
      const at = ms(a.fallbackCachedAt);
      const state: FallbackItem["state"] = a.fallbackVersion === null || at === null ? "missing" : a.fallbackVersion === a.version ? "current" : "behind";
      return { assetId: a.id, name: a.name, version: a.version, cachedVersion: a.fallbackVersion, cachedAgeMinutes: at === null ? null : Math.max(0, Math.round((nowMs - at) / MIN)), state, url: a.locationUrl };
    })
    .sort((x, y) => x.name.localeCompare(y.name));
}

// ---- Fingerprints -------------------------------------------------------------------------------------------------------------------
/** A small stable fingerprint of what a cue says, so a confirmation can tell the cue changed. Not a security hash. */
export function fingerprint(parts: readonly (string | number | boolean | null | undefined)[]): string {
  const s = parts.map((p) => (p === null || p === undefined ? "" : String(p))).join("␟");
  let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
