// Event / Show / Run and version identity (inventory KF-016, KF-017, KF-018, KF-115).
//
//   Event  the container: owner, venue, dates, authoritative time zone, 12/24-hour preference, members.
//   Show   a PLANNED performance inside an event (today's `sessions` row; the plan: sections and cues).
//   Run    ONE execution of a show: a rehearsal or the live run. Actuals belong to a run, never to the show,
//          so a new run cannot overwrite an earlier run's record.
//   Issue  an immutable numbered snapshot of a show's plan (plan_issues).
//
// A Run pins the plan it follows (PlanBasis): either an Issue (its number and content hash) or, explicitly,
// the Draft as it was when the run started. Editing the draft afterwards does not change what the run follows;
// the difference is reported, never applied silently.
//
// State is NOT one status badge. These dimensions are independent, each derived from its own facts, and no
// function here collapses them:
//   lifecycle     is the show active, cancelled or archived        (a record fact)
//   publication   has the plan been issued, and is the draft ahead  (issues vs draft hash)
//   visibility    who may see it                                    (audiences)
//   readiness     is it ready to run                                (lib/domain/requirements.ts: derived from recorded needs and named statements)
//   livePosition  where the run is                                  (lib/session-lifecycle.ts)
//   custody       who may drive the show right now                  (lib/control-authority.ts)

import type { SessionLifecycle } from "@/lib/session-lifecycle";

// ---- Event context (KF-018) ---------------------------------------------------------------------------
export type TimeFormat = "12h" | "24h";

export interface EventContext {
  name: string;
  venue: string | null;
  /** YYYY-MM-DD of the first day, or null. */
  eventDate: string | null;
  /** IANA zone. The zone every printed time of this event is read in. */
  timezone: string;
  timeFormat: TimeFormat;
}

export const DEFAULT_TIME_FORMAT: TimeFormat = "12h";

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.trim() === "" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export type EventContextCheck = { ok: true; value: EventContext } | { ok: false; errors: Partial<Record<keyof EventContext, string>> };

/** The short creation / settings contract: only what the plan's timing and ownership need. */
export function checkEventContext(raw: Partial<Record<keyof EventContext, unknown>>): EventContextCheck {
  const errors: Partial<Record<keyof EventContext, string>> = {};
  const name = typeof raw.name === "string" ? raw.name.replace(/\s+/g, " ").trim() : "";
  if (name === "") errors.name = "Give the event a name.";
  else if ([...name].length > 120) errors.name = "Keep the name to 120 characters or fewer.";
  const venueRaw = typeof raw.venue === "string" ? raw.venue.replace(/\s+/g, " ").trim() : "";
  if ([...venueRaw].length > 160) errors.venue = "Keep the venue to 160 characters or fewer.";
  let eventDate: string | null = null;
  if (raw.eventDate !== undefined && raw.eventDate !== null && String(raw.eventDate).trim() !== "") {
    const d = String(raw.eventDate).trim();
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
    if (ok) eventDate = d;
    else errors.eventDate = "Use a real date like 2026-11-01.";
  }
  const timezone = raw.timezone === undefined || raw.timezone === null || raw.timezone === "" ? "" : String(raw.timezone);
  if (timezone === "") errors.timezone = "Choose the time zone the event runs in.";
  else if (!isValidTimezone(timezone)) errors.timezone = "That isn't a known time zone.";
  const timeFormat = raw.timeFormat === undefined || raw.timeFormat === null || raw.timeFormat === "" ? DEFAULT_TIME_FORMAT : raw.timeFormat;
  if (timeFormat !== "12h" && timeFormat !== "24h") errors.timeFormat = "Choose 12-hour or 24-hour times.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, venue: venueRaw || null, eventDate, timezone, timeFormat: timeFormat as TimeFormat } };
}

// ---- Show lifecycle record facts (KF-021) -------------------------------------------------------------
export type ShowLifecycle = "active" | "cancelled" | "archived";

export interface ShowRecordFacts {
  archivedAt: string | null;
  cancelledAt: string | null;
}

/** A cancelled or archived show keeps everything it had: issues, runs and actuals are never deleted by either. */
export function showLifecycle(f: ShowRecordFacts): ShowLifecycle {
  if (f.archivedAt) return "archived";
  if (f.cancelledAt) return "cancelled";
  return "active";
}

// ---- Version identity (KF-114, KF-115) ----------------------------------------------------------------
export type PlanBasis =
  | { kind: "issue"; issueId: string; versionNumber: number; contentHash: string }
  | { kind: "draft"; contentHash: string };

/** What a run follows, in words. A draft basis says so plainly: nothing approved is being followed. */
export function describeBasis(b: PlanBasis): string {
  return b.kind === "issue" ? `Issued version ${b.versionNumber}` : "An unissued draft";
}

// ---- Run (KF-016, KF-115) -----------------------------------------------------------------------------
export type RunKind = "rehearsal" | "live";
export type RunState = "planned" | "running" | "ended" | "aborted";

export interface RunRecord {
  id: string;
  eventId: string;
  /** The show (session) this run executes. */
  showId: string;
  kind: RunKind;
  state: RunState;
  basis: PlanBasis;
  startedAt: string | null;
  endedAt: string | null;
  startedBy: string | null;
}

const RUN_TRANSITIONS: Record<RunState, RunState[]> = {
  planned: ["running", "aborted"],
  running: ["ended", "aborted"],
  ended: [],
  aborted: [],
};
export function canTransitionRun(from: RunState, to: RunState): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

// ---- Independent state dimensions (KF-017) ------------------------------------------------------------
/**
 * Readiness is its own dimension (Batch 3). "not-assessed": the show's needs were not read. "none-recorded": nothing is recorded as required, so
 * there is nothing to be ready. "blocked": a critical need is not ready. "covered": every recorded critical need is ready or knowingly accepted,
 * which is only as complete as what was recorded. Never a bare "ready".
 */
export type ReadinessDimension = "not-assessed" | "none-recorded" | "blocked" | "covered";

export type PublicationState = "never-issued" | "current" | "draft-ahead";
export type VisibilityAudience = "members" | "display-links";

export interface StateDimensions {
  lifecycle: ShowLifecycle;
  publication: PublicationState;
  /** Who can see the plan. Members always can; display links add outputs that follow share tokens. */
  visibility: VisibilityAudience[];
  readiness: ReadinessDimension;
  livePosition: SessionLifecycle;
  custody: "none" | "mine" | "other" | "unknown" | "read-only";
}

export function publicationState(latestIssueHash: string | null, draftHash: string): PublicationState {
  if (latestIssueHash === null) return "never-issued";
  return latestIssueHash === draftHash ? "current" : "draft-ahead";
}

export function deriveDimensions(i: {
  facts: ShowRecordFacts;
  latestIssueHash: string | null;
  draftHash: string;
  hasDisplayLinks: boolean;
  livePosition: SessionLifecycle;
  custody: StateDimensions["custody"];
  readiness?: ReadinessDimension;
}): StateDimensions {
  return {
    lifecycle: showLifecycle(i.facts),
    publication: publicationState(i.latestIssueHash, i.draftHash),
    visibility: i.hasDisplayLinks ? ["members", "display-links"] : ["members"],
    readiness: i.readiness ?? "not-assessed",
    livePosition: i.livePosition,
    custody: i.custody,
  };
}

/** Collapse the readiness summary into the dimension: it never reports "covered" unless a critical need is recorded and none is blocking. */
export function readinessDimension(s: { recorded: number; critical: { total: number; blocking: number } } | null): ReadinessDimension {
  if (!s) return "not-assessed";
  if (s.recorded === 0) return "none-recorded";
  if (s.critical.blocking > 0) return "blocked";
  return s.critical.total > 0 ? "covered" : "none-recorded";
}
