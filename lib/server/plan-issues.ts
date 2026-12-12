import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/types";
import { buildPlanSnapshot, hashPlanSnapshot, PLAN_SNAPSHOT_SCHEMA, type PlanSnapshot } from "@/lib/plan/snapshot";
import { diffSnapshots, type PlanDiff } from "@/lib/plan/diff";

// Inventory KF-114/KF-116: issued plan versions. Data access only; routes
// under app/api/events/[eventId]/issues do the authorization. Everything
// takes the Supabase client so tests can drive it with a fake.

export interface IssueSummary {
  id: string;
  versionNumber: number;
  label: string | null;
  note: string | null;
  contentHash: string;
  cueCount: number;
  issuedByName: string | null;
  issuedAt: string;
}

const SUMMARY_COLUMNS = "id, version_number, label, note, content_hash, cue_count, issued_by_name, issued_at";

interface IssueRow {
  id: string;
  version_number: number;
  label: string | null;
  note: string | null;
  content_hash: string;
  cue_count: number;
  issued_by_name: string | null;
  issued_at: string;
  snapshot?: PlanSnapshot;
}

const summarize = (r: IssueRow): IssueSummary => ({
  id: r.id,
  versionNumber: r.version_number,
  label: r.label,
  note: r.note,
  contentHash: r.content_hash,
  cueCount: r.cue_count,
  issuedByName: r.issued_by_name,
  issuedAt: r.issued_at,
});

/** The table doesn't exist yet: the prepared migration hasn't been applied to this database. */
export function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /relation .*plan_issues.* does not exist|could not find the table/i.test(error.message ?? "");
}

/** `replayed`: this attempt id had already created the version; nothing new was written. */
export type IssueResult<T> = { ok: true; value: T; replayed?: boolean } | { ok: false; reason: "disabled" | "not-found" | "no-changes" | "conflict" | "error"; message: string; latest?: IssueSummary };

export async function listIssues(client: SupabaseClient, eventId: string): Promise<IssueResult<IssueSummary[]>> {
  const { data, error } = await client.from("plan_issues").select(SUMMARY_COLUMNS).eq("event_id", eventId).order("version_number", { ascending: false });
  if (error) return isMissingTable(error) ? disabled() : fail(error.message);
  return { ok: true, value: ((data ?? []) as IssueRow[]).map(summarize) };
}

export const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read-only: did this exact issue attempt create a version? The caller picks
 * the attempt id before sending the request, so a lost response can be
 * reconciled without guessing from plan content.
 */
export async function findIssueByAttempt(client: SupabaseClient, eventId: string, attemptId: string): Promise<IssueResult<IssueSummary | null>> {
  const { data, error } = await client.from("plan_issues").select(SUMMARY_COLUMNS).eq("event_id", eventId).eq("attempt_id", attemptId).maybeSingle();
  if (error) return isMissingTable(error) ? disabled() : fail(error.message);
  return { ok: true, value: data ? summarize(data as IssueRow) : null };
}

/**
 * Idempotent per `attemptId` (client-chosen UUID, unique per event in the
 * table): sending the same attempt again returns the version it already
 * created instead of making another, so retrying after a lost response is safe.
 */
export async function createIssue(
  client: SupabaseClient,
  input: {
    eventId: string;
    sessions: Session[];
    actor: { userId: string; name: string };
    label?: string | null;
    note?: string | null;
    attemptId?: string | null;
    /** An owner's approval of a CRITICAL amendment, stored with the issue (insert-only). */
    approval?: { userId: string; name: string; note: string | null; summary: unknown };
  }
): Promise<IssueResult<IssueSummary>> {
  const attemptId = input.attemptId && ATTEMPT_ID.test(input.attemptId) ? input.attemptId.toLowerCase() : null;
  if (input.attemptId && !attemptId) return { ok: false, reason: "error", message: "That issue attempt id isn't valid." };
  if (attemptId) {
    const prior = await findIssueByAttempt(client, input.eventId, attemptId);
    if (!prior.ok) return prior;
    if (prior.value) return { ok: true, value: prior.value, replayed: true };
  }
  const snapshot = buildPlanSnapshot(input.sessions);
  const cueCount = snapshot.sessions.reduce((n, s) => n + s.cues.length, 0);
  if (cueCount === 0) return { ok: false, reason: "error", message: "There are no cues to issue yet." };
  const hash = hashPlanSnapshot(snapshot);

  // Up to 3 attempts: two people issuing at once can race for the same number.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: last, error: lastError } = await client
      .from("plan_issues")
      .select(SUMMARY_COLUMNS)
      .eq("event_id", input.eventId)
      .order("version_number", { ascending: false })
      .limit(1);
    if (lastError) return isMissingTable(lastError) ? disabled() : fail(lastError.message);
    const latest = (last as IssueRow[] | null)?.[0];
    if (latest && latest.content_hash === hash) {
      return { ok: false, reason: "no-changes", message: `The plan hasn't changed since version ${latest.version_number}.`, latest: summarize(latest) };
    }
    const { data, error } = await client
      .from("plan_issues")
      .insert({
        event_id: input.eventId,
        version_number: (latest?.version_number ?? 0) + 1,
        label: clean(input.label, 80),
        note: clean(input.note, 1000),
        snapshot_schema: PLAN_SNAPSHOT_SCHEMA,
        snapshot,
        content_hash: hash,
        cue_count: cueCount,
        issued_by_name: input.actor.name,
        issued_by_user_id: input.actor.userId,
        attempt_id: attemptId,
        ...(input.approval
          ? { approved_by_user_id: input.approval.userId, approved_by_name: input.approval.name, approval_note: clean(input.approval.note, 1000), approval_summary: input.approval.summary }
          : {}),
      })
      .select(SUMMARY_COLUMNS)
      .single();
    if (!error && data) return { ok: true, value: summarize(data as IssueRow) };
    if (error?.code === "23505") {
      // Either the version number was taken, or this same attempt landed in the
      // meantime (a duplicate request). The second is a replay, not a conflict.
      if (attemptId) {
        const landed = await findIssueByAttempt(client, input.eventId, attemptId);
        if (landed.ok && landed.value) return { ok: true, value: landed.value, replayed: true };
      }
      continue; // version number taken: re-read and retry
    }
    return isMissingTable(error) ? disabled() : fail(error?.message ?? "Couldn't issue the plan.");
  }
  return { ok: false, reason: "conflict", message: "Someone else issued at the same moment. Try again." };
}

function clean(v: string | null | undefined, max: number): string | null {
  const t = (v ?? "").trim();
  return t === "" ? null : t.slice(0, max);
}

export async function getIssue(client: SupabaseClient, eventId: string, issueId: string): Promise<IssueResult<{ summary: IssueSummary; snapshot: PlanSnapshot }>> {
  const { data, error } = await client.from("plan_issues").select(`${SUMMARY_COLUMNS}, snapshot`).eq("event_id", eventId).eq("id", issueId).maybeSingle();
  if (error) return isMissingTable(error) ? disabled() : fail(error.message);
  if (!data) return { ok: false, reason: "not-found", message: "That issued version doesn't exist." };
  const row = data as IssueRow;
  return { ok: true, value: { summary: summarize(row), snapshot: row.snapshot as PlanSnapshot } };
}

export interface IssueComparison {
  from: { kind: "issue"; summary: IssueSummary };
  to: { kind: "issue"; summary: IssueSummary } | { kind: "current" };
  diff: PlanDiff;
}

/**
 * Compare an issue with the current plan, or with an earlier issue (default:
 * the one immediately before it; the first version has nothing to compare to).
 */
export async function compareIssue(
  client: SupabaseClient,
  input: { eventId: string; issueId: string; against: "current" | "previous" | string; currentSessions: Session[] }
): Promise<IssueResult<IssueComparison | { first: true; summary: IssueSummary }>> {
  const target = await getIssue(client, input.eventId, input.issueId);
  if (!target.ok) return target;

  if (input.against === "current") {
    const diff = diffSnapshots(target.value.snapshot, buildPlanSnapshot(input.currentSessions));
    return { ok: true, value: { from: { kind: "issue", summary: target.value.summary }, to: { kind: "current" }, diff } };
  }

  let otherId = input.against;
  if (input.against === "previous") {
    const list = await listIssues(client, input.eventId);
    if (!list.ok) return list;
    const prior = list.value.filter((i) => i.versionNumber < target.value.summary.versionNumber).sort((a, b) => b.versionNumber - a.versionNumber)[0];
    if (!prior) return { ok: true, value: { first: true, summary: target.value.summary } };
    otherId = prior.id;
  }
  const other = await getIssue(client, input.eventId, otherId);
  if (!other.ok) return other;
  // "from" is always the older version, so the diff reads as an amendment.
  const [older, newer] = other.value.summary.versionNumber <= target.value.summary.versionNumber ? [other, target] : [target, other];
  return {
    ok: true,
    value: { from: { kind: "issue", summary: older.value.summary }, to: { kind: "issue", summary: newer.value.summary }, diff: diffSnapshots(older.value.snapshot, newer.value.snapshot) },
  };
}

/**
 * How the current plan relates to the latest issued version: the answer to
 * "is this document the issued plan, or a draft with later edits?"
 *   unavailable  issued versions aren't enabled on this database (nothing can be said)
 *   none         nothing has been issued: everything is draft
 *   matches      the plan is identical to the latest issue
 *   changed      the plan differs from the latest issue (edits not yet issued)
 * Comparison is by content hash of the resolved plan, so it ignores timestamps.
 */
export type PlanBasis =
  | { status: "unavailable" }
  | { status: "none"; currentHash: string }
  | { status: "matches"; currentHash: string; latest: IssueSummary }
  | { status: "changed"; currentHash: string; latest: IssueSummary };

export async function planBasis(client: SupabaseClient, eventId: string, sessions: Session[]): Promise<PlanBasis> {
  const currentHash = hashPlanSnapshot(buildPlanSnapshot(sessions));
  const { data, error } = await client
    .from("plan_issues")
    .select(SUMMARY_COLUMNS)
    .eq("event_id", eventId)
    .order("version_number", { ascending: false })
    .limit(1);
  if (error) return { status: "unavailable" };
  const latest = (data as IssueRow[] | null)?.[0];
  if (!latest) return { status: "none", currentHash };
  return { status: latest.content_hash === currentHash ? "matches" : "changed", currentHash, latest: summarize(latest) };
}

const disabled = (): IssueResult<never> => ({ ok: false, reason: "disabled", message: "Issued versions aren't enabled on this database yet." });
const fail = (message: string): IssueResult<never> => ({ ok: false, reason: "error", message });

export interface IssueApproval {
  issueId: string;
  approvedByName: string | null;
  note: string | null;
  affectedCues: number;
}

/** Approvals recorded on issues. Best effort and read-only: where the approval columns do not exist yet it is simply empty. */
export async function listApprovals(client: SupabaseClient, eventId: string): Promise<IssueApproval[]> {
  const { data, error } = await client.from("plan_issues").select("id, approved_by_name, approval_note, approval_summary").eq("event_id", eventId).not("approved_by_user_id", "is", null);
  if (error || !data) return [];
  return (data as { id: string; approved_by_name: string | null; approval_note: string | null; approval_summary: { affectedCues?: unknown[] } | null }[]).map((r) => ({
    issueId: r.id,
    approvedByName: r.approved_by_name,
    note: r.approval_note,
    affectedCues: Array.isArray(r.approval_summary?.affectedCues) ? r.approval_summary!.affectedCues!.length : 0,
  }));
}
