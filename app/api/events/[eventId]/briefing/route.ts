import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { listIssues, getIssue } from "@/lib/server/plan-issues";
import { recordsForUser } from "@/lib/server/acknowledgements";
import { diffSnapshots } from "@/lib/plan/diff";
import { briefingDelta } from "@/lib/insight/briefing-delta";
import { can } from "@/lib/domain/capabilities";
import { isDepartment } from "@/lib/domain/department-lens";

// GET : "what changed since my briefing?" for the signed-in person (KF-359): the consequential changes between the version THEY last acknowledged and the latest issued one,
// narrowed to their own cues and their department. People who run or edit the show get every consequential change. Read only; reading it acknowledges nothing.
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const l = await loadContext((await params).eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  const issues = await listIssues(l.client, l.ctx.eventId);
  if (!issues.ok) return NextResponse.json({ ok: true, available: false, summary: "Issued versions aren't available here, so there is nothing to compare." });
  const latest = [...issues.value].sort((a, b) => b.versionNumber - a.versionNumber)[0];
  if (!latest) return NextResponse.json({ ok: true, available: false, summary: "Nothing has been issued yet." });
  const mine = await recordsForUser(l.client, l.ctx.eventId, l.ctx.userId, new Map(issues.value.map((i) => [i.id, i.versionNumber])));
  if (!mine.enabled) return NextResponse.json({ ok: true, available: false, summary: "Acknowledgements aren't enabled here, so your last briefing can't be found." });
  if (!mine.ok) return NextResponse.json({ ok: false, error: "Couldn't read your acknowledgements." }, { status: 503 });
  const acked = mine.value.filter((r) => r.state === "acknowledged").sort((a, b) => b.versionNumber - a.versionNumber)[0];
  if (!acked) return NextResponse.json({ ok: true, available: true, latestVersion: latest.versionNumber, ackedVersion: null, summary: `You haven't acknowledged any version yet. The latest is version ${latest.versionNumber}.`, items: [], reackRequired: true });
  if (acked.versionNumber >= latest.versionNumber) return NextResponse.json({ ok: true, available: true, latestVersion: latest.versionNumber, ackedVersion: acked.versionNumber, summary: `You acknowledged the latest version (${latest.versionNumber}).`, items: [], reackRequired: false });
  const [a, b] = await Promise.all([getIssue(l.client, l.ctx.eventId, acked.issueId), getIssue(l.client, l.ctx.eventId, latest.id)]);
  if (!a.ok || !b.ok) return NextResponse.json({ ok: false, error: "Couldn't read the two versions to compare." }, { status: 503 });
  const everything = can(l.grants, "live.control", { kind: "event", id: l.ctx.eventId }) || can(l.grants, "plan.edit", { kind: "event", id: l.ctx.eventId }) || can(l.grants, "live.call", { kind: "event", id: l.ctx.eventId });
  const cueIds = new Set<string>();
  const rd = await loadReadiness(l.client, l.ctx.eventId);
  if (rd.enabled && !rd.ok) return NextResponse.json({ ok: false, error: "Couldn't work out which cues are yours." }, { status: 503 });
  if (rd.enabled && rd.ok) {
    const mineP = new Set(rd.data.people.filter((p) => p.userId === l.ctx.userId && !p.removedAt).map((p) => p.id));
    const reqs = new Map(rd.data.requirements.map((r) => [r.id, r]));
    for (const asg of rd.data.assignments) {
      if (asg.removedAt || !asg.personId || !mineP.has(asg.personId)) continue;
      const r = reqs.get(asg.requirementId);
      if (r?.scope.level === "cue" && r.scope.id) cueIds.add(r.scope.id);
      if (r?.scope.level === "section" && r.scope.id) for (const c of l.ctx.sections[r.scope.id]?.cueIds ?? []) cueIds.add(c);
    }
  }
  const dept = l.grants.find((g) => g.scope.kind === "department" && isDepartment(g.scope.id))?.scope.id;
  const delta = briefingDelta(diffSnapshots(a.value.snapshot, b.value.snapshot), { cueIds, department: dept && isDepartment(dept) ? dept : null, everything });
  return NextResponse.json({ ok: true, available: true, latestVersion: latest.versionNumber, ackedVersion: acked.versionNumber, ...delta });
}
