import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { can } from "@/lib/domain/capabilities";
import { buildLens, departmentsFor, isDepartment, lensChanges, LIGHTING_DISCLAIMER, PLAYBACK_DISCLAIMER, type MediaFact } from "@/lib/domain/department-lens";
import { compareIssue, listIssues } from "@/lib/server/plan-issues";
import { mediaStatus } from "@/lib/domain/requirements";
import { notEnabled } from "@/lib/server/db-errors";

// GET ?dept=audio|lighting|playback|stage&sessionId= : one department's read-only view of one show (KF-146, 405, 406, 407, 409). The plan comes from the same read
// the rest of the app uses WITHOUT presenter contacts; operator-private notes never appear in a lens. Nothing here writes, fires a device or records an action.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const l = await loadContext((await params).eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  if (!can(l.grants, "plan.read", { kind: "event", id: l.ctx.eventId })) return NextResponse.json({ ok: false, code: "capability_required", error: "You don't have permission to do that." }, { status: 403 });
  const u = new URL(request.url).searchParams;
  const labelsRes = await l.client.from("ops_records").select("data").eq("event_id", l.ctx.eventId).eq("kind", "department_label").is("removed_at", null);
  if (labelsRes.error && !notEnabled(labelsRes.error)) return NextResponse.json({ ok: false, error: "Couldn't read department names." }, { status: 503 });
  const departments = departmentsFor(labelsRes.error ? [] : ((labelsRes.data ?? []) as { data: { department: string; label: string; sortOrder?: number } }[]).map((r) => r.data));
  const dept = u.get("dept") ?? departments[0].id;
  if (!isDepartment(dept)) return NextResponse.json({ ok: false, error: "Unknown department." }, { status: 400 });
  const sessions = l.sessions.filter((s) => !s.archivedAt);
  const session = sessions.find((s) => s.id === u.get("sessionId")) ?? sessions[0];
  if (!session) return NextResponse.json({ ok: true, departments, shows: [], lens: null, changes: [], basis: null, disclaimer: null });

  // Media facts for the playback and audio lenses: only what the readiness model already holds, plus the technical records.
  let media: MediaFact[] = [];
  const loaded = await loadReadiness(l.client, l.ctx.eventId);
  if (loaded.enabled && !loaded.ok) return NextResponse.json({ ok: false, error: "Couldn't read the media list. Nothing was guessed." }, { status: 503 });
  if (loaded.enabled && loaded.ok) {
    const techRes = await l.client.from("ops_records").select("data").eq("event_id", l.ctx.eventId).eq("kind", "media_tech").is("removed_at", null);
    const tech = techRes.error ? [] : ((techRes.data ?? []) as { data: Record<string, unknown> }[]).map((t) => t.data);
    const assets = new Map(loaded.data.media.filter((m) => !m.removedAt).map((m) => [m.id, m]));
    media = loaded.data.requirements.filter((r) => !r.removedAt && r.kind === "media" && r.scope.level === "cue" && r.mediaAssetId && assets.has(r.mediaAssetId)).map((r) => {
      const a = assets.get(r.mediaAssetId as string)!;
      const t = tech.find((x) => x.assetId === a.id);
      const backup = t?.backupAssetId ? assets.get(String(t.backupAssetId)) : undefined;
      let host: string | null = null;
      try { host = a.locationUrl ? new URL(a.locationUrl).hostname : null; } catch { host = null; }
      const st = mediaStatus(a);
      return { cueId: r.scope.id ?? null, name: a.name, kind: a.kind, version: a.version, approved: st.approved, source: host, destination: (t?.destination as string | undefined)?.replace(/_/g, " ") ?? null, inPoint: (t?.inPoint as string | undefined) ?? null, outPoint: (t?.outPoint as string | undefined) ?? null, backup: backup ? `${backup.name} v${backup.version}` : null, backupReady: backup ? mediaStatus(backup).approved : null };
    });
  }

  // What changed since the latest issued version, by cue id.
  let changes: ReturnType<typeof lensChanges> = [];
  let basis: string | null = null;
  const issues = await listIssues(l.client, l.ctx.eventId);
  if (issues.ok && issues.value.length > 0) {
    const latest = [...issues.value].sort((a, b) => b.versionNumber - a.versionNumber)[0];
    const cmp = await compareIssue(l.client, { eventId: l.ctx.eventId, issueId: latest.id, against: "current", currentSessions: l.sessions });
    if (cmp.ok && "diff" in cmp.value) { changes = lensChanges(dept, cmp.value.diff).filter((c) => c.sessionId === session.id); basis = `Compared with issued version ${latest.versionNumber}.`; }
    else basis = "Changes since the last issued version could not be worked out.";
  } else basis = issues.ok ? "Nothing has been issued yet, so there is nothing to compare with." : "Issued versions aren't available on this database.";
  return NextResponse.json({
    ok: true, departments, dept,
    shows: sessions.map((s) => ({ id: s.id, label: `${s.dayLabel} ${s.sessionLabel}`.trim() })),
    show: session.id, lens: buildLens(dept, session, media), changes, basis,
    disclaimer: dept === "lighting" ? LIGHTING_DISCLAIMER : dept === "playback" ? PLAYBACK_DISCLAIMER : null,
  });
}
