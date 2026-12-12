import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { applyUpdate, createShowFrom, getVersion, listTemplates, reviewUpdate, saveTemplate } from "@/lib/server/templates";
import { NOT_CARRIED, snapshotFromStarter, snapshotOf, STARTERS, type TCue } from "@/lib/domain/templates";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";

// GET : the saved templates (newest version of each), the starting points, and what a template never carries.
//       ?review=<sessionId> : what newer template content would change in that show (changes nothing).
// POST {action}:
//   save    {sessionId, name, sectionId?, notes?}            save a show (or one section) as the next version of a template.
//   make    {starter | template(+version), dayLabel, sessionLabel}   make a new show from a starting point or a template version. New ids; cues start as drafts.
//   apply   {sessionId, picks:[{cueId, field}]}               apply only the chosen changes from a review. Nothing is propagated by itself.
// Editors only for writes. Without the prepared tables the answer is "not enabled", never a pretend save.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const review = new URL(request.url).searchParams.get("review");
  if (review) {
    const r = await reviewUpdate(db, { eventId: auth.eventId, sessionId: review });
    if (r.kind === "disabled") return NextResponse.json({ ok: true, enabled: false });
    if (r.kind === "error") return NextResponse.json({ ok: false, error: "Couldn't compare with the template. Nothing was changed." }, { status: 503 });
    return NextResponse.json({ ok: true, enabled: true, review: r.kind === "none" ? null : r });
  }
  const t = await listTemplates(db, auth.eventId);
  if (t.enabled && !t.ok) return NextResponse.json({ ok: false, error: "Couldn't read templates." }, { status: 503 });
  return NextResponse.json({ ok: true, enabled: t.enabled, templates: t.enabled && t.ok ? t.templates : [], starters: STARTERS.map((s) => ({ id: s.id, name: s.name, summary: s.summary, cues: s.cues.length })), notCarried: NOT_CARRIED });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  const db = supabaseAdmin();
  const name = await getUserDisplayName(db, auth.userId);
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null);

  if (b.action === "save") {
    const tname = str(b.name, 80);
    if (!tname || typeof b.sessionId !== "string") return NextResponse.json({ ok: false, error: "Give the template a name (up to 80 characters) and choose a show." }, { status: 400 });
    let sessions;
    try { sessions = await fetchSessions(db, auth.eventId, { contacts: "omit" }); } catch { return NextResponse.json({ ok: false, error: "Couldn't read the show. Nothing was saved." }, { status: 503 }); }
    const session = sessions.find((s) => s.id === b.sessionId);
    if (!session) return NextResponse.json({ ok: false, error: "That show isn't part of this event." }, { status: 404 });
    const r = await saveTemplate(db, { eventId: auth.eventId, session, sectionId: typeof b.sectionId === "string" ? b.sectionId : null, name: tname, notes: str(b.notes, 500), userId: auth.userId, userName: name });
    if (r.kind === "disabled") return NextResponse.json({ ok: false, code: "disabled", error: "Templates aren't enabled on this database yet. Nothing was saved." }, { status: 501 });
    if (r.kind === "empty") return NextResponse.json({ ok: false, error: "There are no cues to save. Cut cues aren't included." }, { status: 400 });
    if (r.kind === "conflict") return NextResponse.json({ ok: false, code: "conflict", error: "Someone saved this template at the same moment. Try again." }, { status: 409 });
    if (r.kind === "error") return NextResponse.json({ ok: false, error: "Couldn't save. Nothing was changed." }, { status: 500 });
    await logActivityAs(db, auth.eventId, auth.userId, "templateSave", `Saved template “${r.name}” version ${r.version}`);
    await appendHistory(db, { eventId: auth.eventId, kind: "show", objectId: session.id, action: "template-save", actorId: auth.userId, actorName: name, summary: `Saved as template “${r.name}” version ${r.version} (${r.cueCount} cues)` });
    return NextResponse.json({ ok: true, name: r.name, version: r.version, cues: r.cueCount, notCarried: NOT_CARRIED }, { status: 201 });
  }

  if (b.action === "make") {
    const day = str(b.dayLabel, 80), label = str(b.sessionLabel, 80);
    if (!day || !label) return NextResponse.json({ ok: false, error: "Give the new show a day and a name." }, { status: 400 });
    let snapshot; let template: { name: string; version: number } | null = null;
    if (typeof b.starter === "string") {
      const st = STARTERS.find((s) => s.id === b.starter);
      if (!st) return NextResponse.json({ ok: false, error: "Unknown starting point." }, { status: 400 });
      snapshot = snapshotFromStarter(st);
    } else if (typeof b.template === "string") {
      const v = await getVersion(db, auth.eventId, b.template, typeof b.version === "number" ? b.version : undefined);
      if (!v.ok) return v.disabled ? NextResponse.json({ ok: false, code: "disabled", error: "Templates aren't enabled on this database yet." }, { status: 501 }) : NextResponse.json({ ok: false, error: "Couldn't read the template. Nothing was made." }, { status: 503 });
      if (!v.row) return NextResponse.json({ ok: false, error: "That template version doesn't exist." }, { status: 404 });
      snapshot = v.row.snapshot; template = { name: v.row.name, version: v.row.version };
    } else if (typeof b.fromSession === "string") {
      // Duplicate a show: its CONTENT only, as a fresh show of drafts. Nothing operational (actuals, readiness, crew, locks, messages) comes with it.
      let all;
      try { all = await fetchSessions(db, auth.eventId, { contacts: "omit" }); } catch { return NextResponse.json({ ok: false, error: "Couldn't read the show. Nothing was made." }, { status: 503 }); }
      const src = all.find((x) => x.id === b.fromSession);
      if (!src) return NextResponse.json({ ok: false, error: "That show isn't part of this event." }, { status: 404 });
      snapshot = snapshotOf(src);
      if (snapshot.cues.length === 0) return NextResponse.json({ ok: false, error: "That show has no cues to copy." }, { status: 400 });
    } else return NextResponse.json({ ok: false, error: "Choose a starting point, a template or a show." }, { status: 400 });
    const r = await createShowFrom(db, { eventId: auth.eventId, snapshot, template, dayLabel: day, sessionLabel: label, userId: auth.userId });
    if (r.kind === "disabled") return NextResponse.json({ ok: false, code: "disabled", error: "Templates aren't enabled on this database yet. The show was not made." }, { status: 501 });
    if (r.kind === "error") return NextResponse.json({ ok: false, error: r.removed ? "Couldn't make the show. Anything started was removed." : "Couldn't make the show, and part of it may remain. Check the show list." }, { status: 500 });
    await logActivityAs(db, auth.eventId, auth.userId, "templateUse", `Made show “${day} ${label}” from ${template ? `template “${template.name}” v${template.version}` : "a starting point"}`);
    return NextResponse.json({ ok: true, sessionId: r.sessionId, cues: r.cues, notCarried: NOT_CARRIED }, { status: 201 });
  }

  if (b.action === "apply") {
    if (typeof b.sessionId !== "string" || !Array.isArray(b.picks) || b.picks.length === 0 || b.picks.length > 400) return NextResponse.json({ ok: false, error: "Choose the changes to apply." }, { status: 400 });
    const picks = (b.picks as { cueId?: unknown; field?: unknown }[]).filter((p) => typeof p.cueId === "string" && typeof p.field === "string") as { cueId: string; field: keyof TCue }[];
    const r = await applyUpdate(db, { eventId: auth.eventId, sessionId: b.sessionId, picks });
    if (r.kind === "none") return NextResponse.json({ ok: false, error: "That show wasn't made from a template." }, { status: 404 });
    if (r.kind === "disabled") return NextResponse.json({ ok: false, code: "disabled", error: "Templates aren't enabled on this database yet." }, { status: 501 });
    if (r.kind === "error") return NextResponse.json({ ok: false, error: "Couldn't compare with the template. Nothing was changed." }, { status: 503 });
    await logActivityAs(db, auth.eventId, auth.userId, "templateUpdate", `Applied ${r.applied} template change${r.applied === 1 ? "" : "s"}`);
    return NextResponse.json({ ok: true, applied: r.applied, skipped: r.skipped, reviewedVersion: r.reviewed });
  }
  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
