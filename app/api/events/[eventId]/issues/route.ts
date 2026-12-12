import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { ATTEMPT_ID, createIssue, findIssueByAttempt, listApprovals, listIssues, planBasis } from "@/lib/server/plan-issues";
import { amendmentGate, approvalSummary } from "@/lib/server/amendment-gate";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";

// Inventory KF-114: issued plan versions. Any member can read the list;
// issuing needs editor access. Read-only with respect to the live show: an
// issue is a stored copy of the plan and changes nothing about it.

const STATUS = { disabled: 501, "not-found": 404, "no-changes": 409, conflict: 409, error: 500 } as const;

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const supabase = supabaseAdmin();
  // ?attempt=<uuid>: read-only reconciliation of one issue attempt, used after a
  // response was lost. It never creates or changes anything.
  const attemptParam = new URL(request.url).searchParams.get("attempt");
  if (attemptParam !== null) {
    if (!ATTEMPT_ID.test(attemptParam)) return NextResponse.json({ ok: false, error: "That issue attempt id isn't valid.", code: "error" }, { status: 400 });
    const found = await findIssueByAttempt(supabase, auth.eventId, attemptParam.toLowerCase());
    if (!found.ok) return NextResponse.json({ ok: false, error: found.message, code: found.reason }, { status: STATUS[found.reason] });
    return NextResponse.json({ ok: true, attempt: found.value ? { status: "created", issue: found.value } : { status: "not-recorded" } });
  }
  const result = await listIssues(supabase, auth.eventId);
  if (!result.ok) return NextResponse.json({ ok: false, error: result.message, code: result.reason }, { status: STATUS[result.reason] });
  // Is the plan as it stands now the latest issue, or a draft with later edits?
  let basis: Awaited<ReturnType<typeof planBasis>> | null = null;
  try {
    basis = await planBasis(supabase, auth.eventId, await fetchSessions(supabase, auth.eventId));
  } catch {
    basis = null; // the list is still useful; the page then says it can't tell
  }
  return NextResponse.json({
    ok: true,
    issues: result.value,
    approvals: await listApprovals(supabase, auth.eventId),
    basis: basis && basis.status !== "unavailable" ? { status: basis.status } : { status: "unknown" },
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  let body: { label?: unknown; note?: unknown; attemptId?: unknown; approveCritical?: unknown; approvalNote?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    /* an empty body is fine: label and note are optional */
  }
  const supabase = supabaseAdmin();
  let sessions;
  try {
    sessions = await fetchSessions(supabase, auth.eventId);
  } catch (e) {
    console.error("[plan-issues] read failed", e);
    return NextResponse.json({ ok: false, error: "Couldn't read the plan. Try again." }, { status: 500 });
  }
  const name = await getUserDisplayName(supabase, auth.userId);

  // A replay of an attempt that already created its version never re-asks (it is recognised before anything else).
  const attemptId = typeof body.attemptId === "string" && ATTEMPT_ID.test(body.attemptId) ? body.attemptId.toLowerCase() : null;
  const prior = attemptId ? await findIssueByAttempt(supabase, auth.eventId, attemptId) : null;
  let approval: { userId: string; name: string; note: string | null; summary: unknown } | undefined;
  if (!(prior && prior.ok && prior.value)) {
    // Inventory KF-117: while a show is running, a CRITICAL amendment needs the owner's explicit approval.
    const gate = await amendmentGate(supabase, auth.eventId, sessions);
    if (gate.state === "unknown") {
      // Required live context could not be established. A failed read is not evidence that no show is running, so
      // nothing is issued, approved or audited: the editor can retry once the read works.
      return NextResponse.json({ ok: false, code: "live_context_unavailable", error: "Couldn't check whether a show is running, so nothing was issued. Try again in a moment." }, { status: 409 });
    }
    if (gate.state === "gated") {
      if (auth.role !== "owner") {
        return NextResponse.json({ ok: false, code: "owner_approval_required", error: "A show is running and this change touches it. Only the event owner can approve and issue it.", review: gate.review }, { status: 403 });
      }
      if (body.approveCritical !== true) {
        return NextResponse.json({ ok: false, code: "approval_required", error: "A show is running and this change touches it. Review it, then approve to issue.", review: gate.review }, { status: 409 });
      }
      approval = { userId: auth.userId, name, note: typeof body.approvalNote === "string" ? body.approvalNote : null, summary: approvalSummary(gate.review) };
    }
  }
  const result = await createIssue(supabase, {
    approval,
    eventId: auth.eventId,
    sessions,
    actor: { userId: auth.userId, name },
    label: typeof body.label === "string" ? body.label : null,
    note: typeof body.note === "string" ? body.note : null,
    attemptId: typeof body.attemptId === "string" ? body.attemptId : null,
  });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.message, code: result.reason, latest: result.latest }, { status: STATUS[result.reason] });
  }
  // A replay already created (and audited) this version: report it, write nothing new.
  if (result.replayed) return NextResponse.json({ ok: true, issue: result.value, replayed: true }, { status: 200 });
  await logActivityAs(supabase, auth.eventId, auth.userId, "issue", `Issued plan version ${result.value.versionNumber}${result.value.label ? ` (${result.value.label})` : ""}${approval ? " with owner approval of a live amendment" : ""}`);
  return NextResponse.json({ ok: true, issue: result.value }, { status: 201 });
}
