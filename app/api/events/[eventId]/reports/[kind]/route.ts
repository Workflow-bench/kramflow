import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { can } from "@/lib/domain/capabilities";
import { notEnabled } from "@/lib/server/db-errors";
import { listIssues } from "@/lib/server/plan-issues";
import { recordsForEvent } from "@/lib/server/acknowledgements";
import { readRunChain } from "@/lib/server/run-log";
import { loadReadiness } from "@/lib/server/readiness-store";
import { buildReadinessView } from "@/lib/readiness-view";
import { effectiveOccurrences } from "@/lib/plan/execution-log";
import { ackReport, issuedVsRun, resourceExceptions } from "@/lib/plan/reports";
import type { SnapshotCue } from "@/lib/plan/snapshot";

/**
 * The stored run basis, validated for the requested show before any planned cue is treated as known. A verified empty show (its entry exists with `cues: []`) is a real, empty plan;
 * a missing, malformed or other-show snapshot is NOT, and must not be reported as zero planned cues.
 */
function baselineFor(snapshot: unknown, showId: string): { ok: true; cues: SnapshotCue[] } | { ok: false; why: string } {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return { ok: false, why: "the stored plan snapshot is missing" };
  const sessions = (snapshot as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions)) return { ok: false, why: "the stored plan snapshot has no list of shows" };
  const show = sessions.find((s) => s && typeof s === "object" && (s as { id?: unknown }).id === showId) as { cues?: unknown } | undefined;
  if (!show) return { ok: false, why: "the stored plan snapshot does not include this show" };
  if (!Array.isArray(show.cues)) return { ok: false, why: "this show's cues in the stored plan snapshot are unreadable" };
  // Every field the comparison reads or renders is checked, nothing is coerced and no cue is dropped: an unsupported cue type (only item and break exist), a non-finite order, a
  // non-string name/status, a time that is neither text nor null, or a repeated cue id (it would change the counts) makes the whole baseline unusable.
  const seen = new Set<string>();
  for (const c of show.cues) {
    if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, why: "a cue in the stored plan snapshot is malformed" };
    const x = c as Record<string, unknown>;
    if (typeof x.id !== "string" || x.id === "") return { ok: false, why: "a cue in the stored plan snapshot has no usable id" };
    if (seen.has(x.id)) return { ok: false, why: "the stored plan snapshot lists the same cue twice" };
    seen.add(x.id);
    if (x.type !== "item" && x.type !== "break") return { ok: false, why: `a cue in the stored plan snapshot has an unsupported type (${typeof x.type === "string" ? `"${x.type.slice(0, 40)}"` : "not text"}); only item and break exist` };
    if (typeof x.order !== "number" || !Number.isFinite(x.order)) return { ok: false, why: "a cue in the stored plan snapshot has no usable order" };
    if (typeof x.name !== "string") return { ok: false, why: "a cue in the stored plan snapshot has no usable name" };
    if (typeof x.status !== "string") return { ok: false, why: "a cue in the stored plan snapshot has no usable status" };
    if (x.start !== null && typeof x.start !== "string") return { ok: false, why: "a cue in the stored plan snapshot has an unusable start time" };
    if (x.end !== null && x.end !== undefined && typeof x.end !== "string") return { ok: false, why: "a cue in the stored plan snapshot has an unusable end time" };
  }
  return { ok: true, cues: show.cues as SnapshotCue[] };
}

// GET /reports/<issued-vs-run|acknowledgements|resource-exceptions>[?showId=] : the fixed operational reports (KF-415). Read-only, role-scoped, with as-of, basis and completeness.
// A source that cannot be read makes the report INCOMPLETE and says so; it is never shown as an empty, fine result.
const NO_STORE = { "Cache-Control": "no-store" };
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string; kind: string }> }) {
  const { eventId, kind } = await params;
  const l = await loadContext(eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  const ev = { kind: "event" as const, id: l.ctx.eventId };
  const asOf = new Date().toISOString();
  type Row = Record<string, unknown>;

  if (kind === "issued-vs-run") {
    if (!can(l.grants, "live.observe", ev)) return NextResponse.json({ ok: false, code: "capability_required" }, { status: 403, headers: NO_STORE });
    const showId = new URL(request.url).searchParams.get("showId") ?? "";
    if (!l.ctx.showIds.has(showId)) return NextResponse.json({ ok: false, error: "That show isn't part of this event." }, { status: 404, headers: NO_STORE });
    const run = await l.client.from("runs").select("id, basis_kind, basis_version_number, basis_snapshot, started_at, ended_at, state").eq("event_id", l.ctx.eventId).eq("show_id", showId).eq("kind", "live").order("started_at", { ascending: false }).limit(1);
    if (run.error) return NextResponse.json({ ok: true, report: { asOf, scope: "One show", basis: "unknown", complete: false, limits: [notEnabled(run.error) ? "Run records aren't installed on this database, so nothing can be compared." : "The run record could not be read, so nothing can be compared."], rows: [], performedCount: 0, plannedCount: 0 } }, { headers: NO_STORE });
    const r = (run.data as Row[] | null)?.[0];
    if (!r) return NextResponse.json({ ok: true, report: { asOf, scope: "One show", basis: "No run recorded", complete: true, limits: ["No live run has been recorded for this show."], rows: [], performedCount: 0, plannedCount: 0 } }, { headers: NO_STORE });
    const base = baselineFor(r.basis_snapshot, showId);
    // KF-11: a recovery from Finish opens a new run that continues the ended one; the report reads the chain, so it agrees with the live timing (which keeps the cue times from before Finish).
    const log = await readRunChain(l.client, l.ctx.eventId, r.id as string, { limit: 1000 });
    const events = log.enabled && log.ok ? log.events : [];
    const basis = r.basis_kind === "issue" ? `Issued version ${r.basis_version_number}` : "A draft plan that was not an issued version";
    const report = issuedVsRun({ planned: base.ok ? base.cues : [], baselineKnown: base.ok, baselineWhy: base.ok ? undefined : base.why, occurrences: effectiveOccurrences(events), basisLabel: `${basis} (run ${r.state}, started ${r.started_at ?? "unknown"})`, asOf, logReadable: log.enabled && log.ok, logTruncated: events.length >= 1000 });
    if (log.enabled && log.ok && log.chain.length > 1) report.limits = [...report.limits, `This run continues ${log.chain.length - 1} earlier run${log.chain.length > 2 ? "s" : ""} of the same show that ended with Finish and were then recovered; their records are included, oldest first. The earlier runs are stored unchanged.`];
    if (log.enabled && log.ok && log.broken) { report.complete = false; report.limits = [...report.limits, "An earlier run this one continues could not be read, so its records are missing here."]; }
    return NextResponse.json({ ok: true, report }, { headers: NO_STORE });
  }

  if (kind === "acknowledgements") {
    if (!can(l.grants, "plan.issue", ev)) return NextResponse.json({ ok: false, code: "capability_required" }, { status: 403, headers: NO_STORE });
    const issues = await listIssues(l.client, l.ctx.eventId);
    const latest = issues.ok ? issues.value[0] ?? null : null;
    const collab = await l.client.from("event_collaborators").select("user_id, invited_email, status").eq("event_id", l.ctx.eventId);
    const people = collab.error ? [] : ((collab.data ?? []) as { user_id: string | null; invited_email: string; status: string }[]).filter((c) => c.status === "accepted").map((c) => ({ who: c.invited_email, userId: c.user_id }));
    const versionOf = new Map((issues.ok ? issues.value : []).map((i) => [i.id, i.versionNumber]));
    const acks = await recordsForEvent(l.client, l.ctx.eventId, versionOf);
    const records: { userId: string; issueId: string; state: "acknowledged" | "opened" | "delivered"; at: string | null }[] = [];
    if (acks.enabled && acks.ok) for (const [userId, list] of acks.value) for (const a of list) records.push({ userId, issueId: a.issueId, state: a.state, at: a.at });
    const rep = ackReport({ latestVersion: latest?.versionNumber ?? null, latestIssueId: latest?.id ?? null, people, records, asOf, recordsReadable: acks.enabled && acks.ok && issues.ok && !collab.error });
    if (!issues.ok) rep.limits.push("Issued versions couldn't be read.");
    return NextResponse.json({ ok: true, report: rep }, { headers: NO_STORE });
  }

  if (kind === "resource-exceptions") {
    if (!can(l.grants, "requirements.manage", ev)) return NextResponse.json({ ok: false, code: "capability_required" }, { status: 403, headers: NO_STORE });
    const loaded = await loadReadiness(l.client, l.ctx.eventId);
    if (!loaded.enabled || !loaded.ok) return NextResponse.json({ ok: true, report: resourceExceptions({ items: [], asOf, readable: false }) }, { headers: NO_STORE });
    const d = loaded.data;
    const view = buildReadinessView({ serverNow: l.ctx.nowIso, planVersion: l.ctx.planVersion, requirements: d.requirements, assignments: d.assignments, assertions: d.assertions, media: d.media }, l.sessions, { showId: null, currentOrder: null }, Date.now());
    // Each row carries its own requirement id and the override the evaluator COUNTED for it (expired, withdrawn or superseded statements are not it).
    const items = view.active.map((r) => { const e = view.evals.get(r.id)!; return { id: r.id, title: r.title, kind: r.kind, state: e.state, owner: r.ownerName, shortBy: e.shortBy, override: e.override ? { by: e.override.actorName, at: e.override.at, note: e.override.note } : null }; });
    return NextResponse.json({ ok: true, report: resourceExceptions({ items, asOf, readable: true }) }, { headers: NO_STORE });
  }
  return NextResponse.json({ ok: false, error: "Unknown report." }, { status: 404, headers: NO_STORE });
}
