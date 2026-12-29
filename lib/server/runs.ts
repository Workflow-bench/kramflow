import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/types";
import { buildPlanSnapshot, hashPlanSnapshot, type PlanSnapshot } from "@/lib/plan/snapshot";
import { diffSnapshots } from "@/lib/plan/diff";
import { reviewAmendment, type AmendmentReview, type LiveContext } from "@/lib/plan/amendment";
import { canTransitionRun, type PlanBasis, type RunKind, type RunRecord, type RunState } from "@/lib/domain/model";
import { notEnabled } from "./db-errors";

// Inventory KF-016/KF-115. A Run is ONE execution of a show (a session), pinned to the plan it follows.
//   - Starting a live show records a run whose basis is either the ISSUED version whose content matches the plan
//     exactly, or, explicitly, the unissued DRAFT as it stood. The plan at that moment is stored with the run so
//     later edits can be compared to it (drift) without guessing.
//   - Run records are never overwritten: ending or aborting one only sets its state; a new start is a new row.
//   - At most one running live run per show (a unique index in the prepared migration, and a read here): a repeat
//     start returns the same run.
// Persistence needs the prepared migration (table `runs`); until then every call answers { enabled: false } and the
// show runs exactly as before, with no record. Nothing here changes live state.

export interface StoredRun extends RunRecord {
  basisSnapshot: PlanSnapshot;
}

interface RunRow {
  id: string;
  event_id: string;
  show_id: string;
  kind: RunKind;
  state: RunState;
  basis_kind: "issue" | "draft";
  basis_issue_id: string | null;
  basis_version_number: number | null;
  basis_hash: string;
  basis_snapshot: PlanSnapshot;
  started_at: string | null;
  ended_at: string | null;
  started_by_user_id: string | null;
}

const COLUMNS = "id, event_id, show_id, kind, state, basis_kind, basis_issue_id, basis_version_number, basis_hash, basis_snapshot, started_at, ended_at, started_by_user_id";

function map(r: RunRow): StoredRun {
  const basis: PlanBasis = r.basis_kind === "issue" && r.basis_issue_id && r.basis_version_number !== null ? { kind: "issue", issueId: r.basis_issue_id, versionNumber: r.basis_version_number, contentHash: r.basis_hash } : { kind: "draft", contentHash: r.basis_hash };
  return { id: r.id, eventId: r.event_id, showId: r.show_id, kind: r.kind, state: r.state, basis, startedAt: r.started_at, endedAt: r.ended_at, startedBy: r.started_by_user_id, basisSnapshot: r.basis_snapshot };
}

export type RunOutcome<T> = { enabled: true; ok: true; value: T } | { enabled: true; ok: false; message: string } | { enabled: false };

export async function getRunningRun(client: SupabaseClient, eventId: string, showId: string): Promise<RunOutcome<StoredRun | null>> {
  const { data, error } = await client.from("runs").select(COLUMNS).eq("event_id", eventId).eq("show_id", showId).eq("kind", "live").eq("state", "running").maybeSingle();
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false, message: "Couldn't read the run." };
  return { enabled: true, ok: true, value: data ? map(data as RunRow) : null };
}

/** The show's most recently ended live run (Finish), if any. A recovery from Finish records it as the run the new one continues (KF-11). Null when there is none or it cannot be read. */
export async function getLatestEndedRun(client: SupabaseClient, eventId: string, showId: string): Promise<string | null> {
  const { data, error } = await client.from("runs").select("id, ended_at").eq("event_id", eventId).eq("show_id", showId).eq("kind", "live").eq("state", "ended").order("ended_at", { ascending: false }).limit(1);
  if (error || !data) return null;
  return (data as { id: string }[])[0]?.id ?? null;
}

/** The plan this run would pin right now: the issued version that matches it exactly, else the draft. */
export async function resolveBasis(client: SupabaseClient, eventId: string, sessions: Session[]): Promise<{ basis: PlanBasis; snapshot: PlanSnapshot }> {
  const snapshot = buildPlanSnapshot(sessions);
  const hash = hashPlanSnapshot(snapshot);
  const { data, error } = await client.from("plan_issues").select("id, version_number, content_hash").eq("event_id", eventId).eq("content_hash", hash).order("version_number", { ascending: false }).limit(1);
  const issue = !error ? (data as { id: string; version_number: number; content_hash: string }[] | null)?.[0] : undefined;
  return { basis: issue ? { kind: "issue", issueId: issue.id, versionNumber: issue.version_number, contentHash: hash } : { kind: "draft", contentHash: hash }, snapshot };
}

/** Record the start of a live run. Idempotent per show: a second start while one is running returns it. */
export async function startLiveRun(
  client: SupabaseClient,
  input: { eventId: string; showId: string; actor: { userId: string | null }; sessions: Session[] }
): Promise<RunOutcome<{ run: StoredRun; created: boolean }>> {
  const existing = await getRunningRun(client, input.eventId, input.showId);
  if (!existing.enabled) return existing;
  if (!existing.ok) return existing;
  if (existing.value) return { enabled: true, ok: true, value: { run: existing.value, created: false } };
  const { basis, snapshot } = await resolveBasis(client, input.eventId, input.sessions);
  const { data, error } = await client
    .from("runs")
    .insert({
      event_id: input.eventId,
      show_id: input.showId,
      kind: "live",
      state: "running",
      basis_kind: basis.kind,
      basis_issue_id: basis.kind === "issue" ? basis.issueId : null,
      basis_version_number: basis.kind === "issue" ? basis.versionNumber : null,
      basis_hash: basis.contentHash,
      basis_snapshot: snapshot,
      started_by_user_id: input.actor.userId,
    })
    .select(COLUMNS)
    .single();
  if (error) {
    if (notEnabled(error)) return { enabled: false };
    if (error.code === "23505") {
      // Lost the race to another start of the same show: that run is the answer.
      const again = await getRunningRun(client, input.eventId, input.showId);
      if (again.enabled && again.ok && again.value) return { enabled: true, ok: true, value: { run: again.value, created: false } };
    }
    return { enabled: true, ok: false, message: "Couldn't record the run." };
  }
  return { enabled: true, ok: true, value: { run: map(data as RunRow), created: true } };
}

/** End or abort the running live run of a show. Only that row's state changes; nothing is deleted. When a run was ended, `run` is that run as it stood (its id and plan basis), so the command that ended it can be recorded in it (KF-11). */
export async function endLiveRun(client: SupabaseClient, input: { eventId: string; showId: string; state: Extract<RunState, "ended" | "aborted"> }): Promise<RunOutcome<{ ended: boolean; run?: StoredRun }>> {
  const current = await getRunningRun(client, input.eventId, input.showId);
  if (!current.enabled) return current;
  if (!current.ok) return current;
  if (!current.value) return { enabled: true, ok: true, value: { ended: false } };
  if (!canTransitionRun(current.value.state, input.state)) return { enabled: true, ok: true, value: { ended: false } };
  const { error } = await client.from("runs").update({ state: input.state, ended_at: new Date().toISOString() }).eq("id", current.value.id).eq("state", "running");
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false, message: "Couldn't close the run." };
  return { enabled: true, ok: true, value: { ended: true, run: current.value } };
}

/** What changed in the plan since this run started, reviewed for a live show. */
export function runDrift(run: StoredRun, sessions: Session[], live: LiveContext | null): { identical: boolean; review: AmendmentReview; currentHash: string } {
  const now = buildPlanSnapshot(sessions);
  const diff = diffSnapshots(run.basisSnapshot, now);
  return { identical: diff.identical, review: reviewAmendment(diff, run.basisSnapshot, now, live), currentHash: hashPlanSnapshot(now) };
}
