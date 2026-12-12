import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { listIssues, planBasis } from "@/lib/server/plan-issues";
import { loadReadiness } from "@/lib/server/readiness-store";
import { buildFullEvent, type ActualLite } from "@/lib/export/full-event";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";
import type { ExportPlanBasis } from "@/lib/export/cue-export";

// GET : the portable full-event JSON (KF-089), schema in docs/export/EVENT-EXPORT-SCHEMA.md. Editors and owners. Presenter contacts are never in it.
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  let sessions;
  try { sessions = await fetchSessions(db, auth.eventId, { contacts: "omit" }); } catch { return NextResponse.json({ ok: false, error: "Couldn't read the plan. Nothing was exported." }, { status: 503 }); }
  const ev = await db.from("events").select("id, name, venue, timezone, event_date").eq("id", auth.eventId).maybeSingle();
  if (ev.error || !ev.data) return NextResponse.json({ ok: false, error: "Couldn't read the event. Nothing was exported." }, { status: 503 });
  const e = ev.data as { id: string; name: string; venue: string | null; timezone: string | null; event_date: string | null };

  const issues = await listIssues(db, auth.eventId);
  const b = await planBasis(db, auth.eventId, sessions);
  const basis: ExportPlanBasis = b.status === "unavailable" || b.status === "none" ? { status: b.status } : { status: b.status, versionNumber: b.latest.versionNumber, issuedAt: b.latest.issuedAt };

  let actuals: Record<string, ActualLite> | null = null;
  const live = await db.from("live_state").select("item_actuals").eq("event_id", auth.eventId).maybeSingle();
  if (!live.error) {
    actuals = {};
    for (const [cueId, a] of Object.entries(((live.data as { item_actuals?: Record<string, { actualStart?: string | null; actualEnd?: string | null }> } | null)?.item_actuals) ?? {})) actuals[cueId] = { actualStart: a.actualStart ?? null, actualEnd: a.actualEnd ?? null };
  }
  const rd = await loadReadiness(db, auth.eventId);
  if (rd.enabled && !rd.ok) return NextResponse.json({ ok: false, error: "Couldn't read requirements and media. Nothing was exported." }, { status: 503 });
  const actorName = await getUserDisplayName(db, auth.userId);
  const built = buildFullEvent({
    event: { id: e.id, name: e.name, venue: e.venue, timezone: e.timezone, eventDate: e.event_date }, sessions,
    issues: issues.ok ? issues.value.map((i) => ({ versionNumber: i.versionNumber, label: i.label, note: i.note, contentHash: i.contentHash, cueCount: i.cueCount, issuedByName: i.issuedByName, issuedAt: i.issuedAt })) : null,
    actuals, requirements: rd.enabled && rd.ok ? rd.data.requirements : null, assignments: rd.enabled && rd.ok ? rd.data.assignments : null,
    people: rd.enabled && rd.ok ? rd.data.people.filter((p) => !p.removedAt).map((p) => ({ id: p.id, name: p.name, department: p.department ?? null })) : null,
    media: rd.enabled && rd.ok ? rd.data.media : null, actor: { name: actorName, role: auth.role }, generatedAt: new Date().toISOString(), basis,
  });
  if ("error" in built) return NextResponse.json({ ok: false, error: built.error }, { status: 400 });
  await logActivityAs(db, auth.eventId, auth.userId, "exportFull", "Exported the full event as JSON");
  return new NextResponse(built.body, { headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${built.filename}"`, "Cache-Control": "no-store" } });
}
