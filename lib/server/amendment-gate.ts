import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/types";
import { buildPlanSnapshot, type PlanSnapshot } from "@/lib/plan/snapshot";
import { diffSnapshots } from "@/lib/plan/diff";
import { reviewAmendment, type AmendmentReview, type LiveContext } from "@/lib/plan/amendment";
import { getRunningRun } from "@/lib/server/runs";
import { notEnabled } from "@/lib/server/db-errors";

// Inventory KF-117: should issuing this plan need an owner's approval? Yes when a show is running right now and the
// change since the plan that show follows is CRITICAL (lib/plan/amendment.ts). "Running right now" comes from the live
// row (authoritative), not from the run record, so the gate still holds on a database without the runs table.
//
// Three answers, never two. "clear" means the context was READ and nothing needs approval (no active show, not started,
// finished by the plan the show follows, nothing critical, or no baseline exists to compare against). "gated" means a
// critical change touches a running show. "unknown" means required context could not be established (a failed or absent
// read, a malformed row): the caller must refuse to issue, because a failed read is not evidence that no show is live.
//
// Finished is judged against the plan the show FOLLOWS (the baseline), never against the edited plan: removing cues
// from the edit must not make a running show look finished.

export type Gate = { state: "clear" } | { state: "gated"; review: AmendmentReview } | { state: "unknown"; reason: string };

const unknown = (reason: string): Gate => ({ state: "unknown", reason });

export async function amendmentGate(client: SupabaseClient, eventId: string, sessions: Session[]): Promise<Gate> {
  let live: { active_session_id?: unknown; progress_by_session?: unknown } | null;
  try {
    const r = await client.from("live_state").select("active_session_id, progress_by_session").eq("event_id", eventId).single();
    if (r.error || !r.data) return unknown("live-state-unreadable");
    live = r.data as typeof live;
  } catch {
    return unknown("live-state-unreadable");
  }
  const showId = live!.active_session_id;
  if (showId === null || showId === undefined || showId === "") return { state: "clear" }; // read, and no show is active
  if (typeof showId !== "string") return unknown("live-state-malformed");
  const progress = live!.progress_by_session;
  if (progress !== null && progress !== undefined && (typeof progress !== "object" || Array.isArray(progress))) return unknown("live-state-malformed");
  const posRaw = (progress as Record<string, { currentOrder?: unknown } | undefined> | null | undefined)?.[showId]?.currentOrder ?? null;
  if (posRaw === null) return { state: "clear" }; // active show that has not started
  if (typeof posRaw !== "number" || !Number.isFinite(posRaw)) return unknown("live-state-malformed");
  const ctx: LiveContext = { sessionId: showId, currentOrder: posRaw };

  let baseline: PlanSnapshot | null = null;
  try {
    const run = await getRunningRun(client, eventId, showId);
    if (run.enabled && !run.ok) return unknown("run-unreadable");
    if (run.enabled && run.value) baseline = run.value.basisSnapshot;
    if (!baseline) {
      const { data, error } = await client.from("plan_issues").select("snapshot").eq("event_id", eventId).order("version_number", { ascending: false }).limit(1);
      if (error) return notEnabled(error) ? { state: "clear" } : unknown("baseline-unreadable"); // no issues table: issuing itself is not enabled
      baseline = ((data as { snapshot: PlanSnapshot }[] | null)?.[0]?.snapshot) ?? null;
    }
    if (!baseline) return { state: "clear" }; // read, and there is no issued version or run to compare against

    const followed = baseline.sessions.find((x) => x.id === showId);
    const lastOrder = followed ? Math.max(0, ...followed.cues.map((c) => c.order)) : 0;
    if (followed && posRaw > lastOrder) return { state: "clear" }; // finished, by the plan it followed (not by the edited one)

    const after = buildPlanSnapshot(sessions);
    const review = reviewAmendment(diffSnapshots(baseline, after), baseline, after, ctx);
    return review.critical ? { state: "gated", review } : { state: "clear" };
  } catch {
    return unknown("context-unavailable");
  }
}

/** What is stored with an approved issue: the review in brief, never the plan itself. */
export function approvalSummary(review: AmendmentReview) {
  return {
    counts: review.counts,
    reasons: review.reasons,
    roles: review.roles,
    outputs: review.outputs,
    affectedCues: review.affectedCues.map((c) => ({ id: c.id, name: c.name, kinds: c.kinds, inLiveWindow: c.inLiveWindow })),
  };
}
