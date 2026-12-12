import "server-only";
import type { Loaded } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { buildReadinessView } from "@/lib/readiness-view";
import { handoverBrief, type Handover, type SourceState } from "@/lib/insight/handover";
import { executiveOverview, type ExecOverview } from "@/lib/insight/executive";
import { can } from "@/lib/domain/capabilities";
import { readRunEvents } from "@/lib/server/run-log";
import { effectiveOccurrences } from "@/lib/plan/execution-log";
import { forecastFrom } from "@/lib/plan/reports";
import type { PlanSnapshot } from "@/lib/plan/snapshot";

// The brief a person gets from KramFlow (R1 F7): the caller handover brief (KF-365) and, for people who can issue plan versions, the executive overview (KF-412). Built ONLY from
// what the server can read now, for the person asking, and every source that could not be read is named in `unavailable` so a missing source is never shown as "none". Read-only:
// it takes no control, sends nothing and decides no policy.
type Row = Record<string, unknown>;
export interface InsightBody {
  ok: true;
  generatedAt: string;
  handover: Handover | null;
  executive: ExecOverview | null;
  executiveNote: string | null;
  /** Approvals already RECORDED on issued versions (null = could not be read). Requests still waiting have no stored source. */
  recordedApprovals: { issueId: string; by: string | null; note: string | null; affectedCues: number }[] | null;
  forecastBasis: string;
  unavailable: string[];
}

export async function buildInsight(l: Loaded, nowMs = Date.now()): Promise<InsightBody> {
  const unavailable: string[] = [];
  const eventScope = { kind: "event" as const, id: l.ctx.eventId };
  const wantsExec = can(l.grants, "plan.issue", eventScope);

  // Where the live show is (read-only).
  let showId: string | null = null;
  let currentOrder: number | null = null;
  let controlHolder: string | null = null;
  let liveState: SourceState = "known";
  const live = await l.client.from("live_state").select("active_session_id, progress_by_session, controller_id, controller_claimed_at").eq("event_id", l.ctx.eventId).maybeSingle();
  if (live.error || !live.data) { liveState = "unknown"; unavailable.push("Where the live show is right now couldn't be read."); }
  else {
    const d = live.data as Row;
    showId = typeof d.active_session_id === "string" && d.active_session_id ? d.active_session_id : null;
    const prog = (d.progress_by_session ?? {}) as Record<string, { currentOrder?: unknown } | undefined>;
    const o = showId ? prog[showId]?.currentOrder : null;
    currentOrder = typeof o === "number" ? o : null;
    if (d.controller_id && d.controller_claimed_at) controlHolder = "someone (the live controls are claimed)";
    else controlHolder = null;
  }

  // What still has to be ready.
  const loaded = await loadReadiness(l.client, l.ctx.eventId);
  let blockers: ReturnType<typeof buildReadinessView>["blockers"] = [];
  let readinessState: SourceState = "known";
  if (!loaded.enabled) { readinessState = "not-tracked"; unavailable.push("Show readiness isn't installed on this database, so what is not ready can't be listed."); }
  else if (!loaded.ok) { readinessState = "unknown"; unavailable.push("Show readiness couldn't be read, so what is not ready can't be listed."); }
  else {
    const view = buildReadinessView({ serverNow: l.ctx.nowIso, planVersion: l.ctx.planVersion, requirements: loaded.data.requirements, assignments: loaded.data.assignments, assertions: loaded.data.assertions, media: loaded.data.media }, l.sessions, { showId, currentOrder }, nowMs);
    blockers = view.blockers;
  }

  // Open exceptions and incidents recorded for this event.
  const RECORD_CAP = 200;
  const recs = await l.client.from("ops_records").select("id, kind, state, data").eq("event_id", l.ctx.eventId).in("kind", ["exception", "incident"]).is("removed_at", null).limit(RECORD_CAP);
  let recordsState: SourceState = "known";
  const openRecords: { id: string; kind: string; state: string | null; data: Record<string, unknown> }[] = [];
  if (recs.error) { recordsState = "unknown"; unavailable.push("Coordination records (exceptions, incidents) couldn't be read, so open issues are not listed."); }
  else {
    if (((recs.data ?? []) as Row[]).length >= RECORD_CAP) { recordsState = "partial"; unavailable.push(`Only the first ${RECORD_CAP} coordination records were read, so the open issues and incidents listed may be incomplete.`); }
    for (const r of (recs.data ?? []) as Row[]) if (!(r.kind === "exception" && r.state === "closed")) openRecords.push({ id: String(r.id), kind: String(r.kind), state: (r.state as string | null) ?? null, data: (r.data as Record<string, unknown>) ?? {} });
  }

  // Cues: what is on air and what is next, from the plan as it is now.
  const show = showId ? l.sessions.find((s) => s.id === showId) : undefined;
  const ordered = show ? [...show.items].filter((p) => p.status !== "cut").sort((a, b) => a.order - b.order) : [];
  const cur = currentOrder !== null ? ordered.find((p) => p.order === currentOrder) : undefined;
  // The live record says a show is active. "Nothing is running" is only true when it says NO show is active. An active show whose position can't be matched to the plan (not in the
  // readable plan, no recorded current cue, or a recorded cue that is missing, cut or out of range) is a mismatch: say it is not known, and say why, never idle or finished.
  if (liveState === "known" && showId) {
    if (!show) { liveState = "unknown"; unavailable.push("A show is running but it isn't in the plan this account can read, so the live position can't be described."); }
    else if (currentOrder === null) { liveState = "unknown"; unavailable.push("A show is active but its current cue isn't recorded, so the live position can't be described."); }
    else if (!cur) { liveState = "unknown"; unavailable.push(`The live record puts the show at cue ${currentOrder}, but the current plan has no such cue (removed, cut or renumbered), so the live position can't be described.`); }
  }
  const next = ordered.filter((p) => currentOrder !== null && p.order > currentOrder).slice(0, 5);

  unavailable.push("Plan changes not yet confirmed to the crew aren't listed here; see Plan and Issue.");
  unavailable.push("Cues on hold aren't listed here; see the Run screen.");
  const handover = handoverBrief({
    current: cur ? { id: cur.id, name: cur.title } : null,
    next: next.map((p) => ({ id: p.id, name: p.title, startsAt: p.scheduledStart ?? null })),
    blockers,
    openIssues: openRecords.filter((r) => r.kind === "exception" && r.state !== "closed").map((r) => ({ id: r.id, text: String(r.data.summary ?? "Exception") })),
    pendingChanges: [],
    heldCues: [],
    sources: { live: liveState, next: "known", readiness: readinessState, records: recordsState, pendingChanges: "not-tracked", heldCues: "not-tracked" },
    controlHolder,
    generatedBy: l.ctx.actorName,
  });

  let executive: ExecOverview | null = null;
  let recordedApprovals: InsightBody["recordedApprovals"] = null;
  let forecastBasis = "";
  if (wantsExec) {
    // Finish forecast: only from what the live controls recorded for the running show, against the plan that run followed. Remaining cues are assumed to run to plan, and it says so.
    let forecast: Parameters<typeof executiveOverview>[0]["forecast"] = { plannedEnd: null, predictedEnd: null, basis: "none" };
    forecastBasis = "No run is in progress, so there is no forecast.";
    if (showId) {
      const run = await l.client.from("runs").select("id, basis_snapshot").eq("event_id", l.ctx.eventId).eq("show_id", showId).eq("kind", "live").eq("state", "running").maybeSingle();
      if (run.error || !run.data) { unavailable.push("The running show's run record couldn't be read, so no finish forecast is given."); forecastBasis = "The run record could not be read."; }
      else {
        const snap = (run.data as Row).basis_snapshot as PlanSnapshot;
        const log = await readRunEvents(l.client, l.ctx.eventId, { runId: (run.data as Row).id as string, limit: 1000 });
        if (!(log.enabled && log.ok)) { unavailable.push("The run log couldn't be read, so no finish forecast is given."); forecastBasis = "The run log could not be read."; }
        else {
          const f = forecastFrom({ planned: snap?.sessions?.find((x) => x.id === showId)?.cues ?? [], occurrences: effectiveOccurrences(log.events) });
          forecast = { plannedEnd: f.plannedEnd, predictedEnd: f.predictedEnd, basis: f.basis };
          forecastBasis = f.basis === "actuals" ? `From the latest recorded cue start (${f.driftMinutes} min against plan); it assumes the remaining cues run to plan.` : "Nothing has been recorded as started yet, so this is the plan.";
        }
      }
    }
    const appr = await l.client.from("plan_issues").select("id, approved_by_name, approval_note, approval_summary").eq("event_id", l.ctx.eventId).not("approved_by_user_id", "is", null);
    if (appr.error) unavailable.push("Recorded approvals couldn't be read.");
    else recordedApprovals = ((appr.data ?? []) as { id: string; approved_by_name: string | null; approval_note: string | null; approval_summary: { affectedCues?: unknown[] } | null }[]).map((r) => ({ issueId: r.id, by: r.approved_by_name, note: r.approval_note, affectedCues: Array.isArray(r.approval_summary?.affectedCues) ? r.approval_summary!.affectedCues!.length : 0 }));
    executive = executiveOverview({
      criticalNotReady: blockers.filter((b) => b.criticality === "critical" && b.state !== "ready" && b.state !== "overridden").map((b) => ({ title: b.title, owner: b.owner, cause: b.cause })),
      approvals: [],
      openIncidents: openRecords.filter((r) => r.kind === "incident" && r.state !== "resolved").map((r) => ({ id: r.id, severity: String(r.data.severity ?? "note"), summary: String(r.data.summary ?? "Incident"), owner: (r.data.owner as string | undefined) ?? null })),
      forecast,
      financeLink: null,
      sources: { readiness: readinessState, records: recordsState, approvalRequests: "not-tracked" },
    });
    unavailable.push("Approval REQUESTS still waiting have no stored source, so none are listed as waiting; only approvals already recorded are shown.");
  }
  return { ok: true, generatedAt: new Date(nowMs).toISOString(), handover, executive, executiveNote: wantsExec ? null : "The executive overview is for people who can issue plan versions.", recordedApprovals, forecastBasis, unavailable };
}
