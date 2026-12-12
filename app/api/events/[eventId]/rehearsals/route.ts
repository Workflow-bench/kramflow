import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { listRehearsals, saveRehearsal, type RehearsalPass } from "@/lib/server/rehearsals";

// Inventory KF-149: save and list NAMED rehearsal runs. A rehearsal is its own run (kind "rehearsal") with its own record; this
// route never reads or writes live_state and never touches a live run. It is not a way to operate the show.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "live.observe");
  if (auth instanceof NextResponse) return auth;
  const showId = new URL(request.url).searchParams.get("showId");
  const r = await listRehearsals(supabaseAdmin(), auth.eventId, showId);
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read the rehearsals." }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled: r.enabled, rehearsals: r.rehearsals }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "live.call");
  if (auth instanceof NextResponse) return auth;
  let body: { runId?: unknown; showId?: unknown; name?: unknown; notes?: unknown; passes?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body.runId !== "string" || !UUID.test(body.runId)) return NextResponse.json({ ok: false, error: "runId must be a UUID chosen before the first save." }, { status: 400 });
  if (typeof body.showId !== "string" || !body.showId) return NextResponse.json({ ok: false, error: "showId is required." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
  if (name.length < 3 || name.length > 80) return NextResponse.json({ ok: false, code: "name_required", error: "Name this rehearsal (3–80 characters)." }, { status: 400 });
  const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.replace(/\s+/g, " ").trim().slice(0, 1000) : null;
  if (!Array.isArray(body.passes) || body.passes.length > 2000) return NextResponse.json({ ok: false, error: "passes must be a list." }, { status: 400 });
  const passes: RehearsalPass[] = [];
  for (const p of body.passes as Record<string, unknown>[]) {
    if (!p || typeof p.programId !== "string" || !UUID.test(p.programId) || typeof p.startedAt !== "string" || Number.isNaN(Date.parse(p.startedAt)) || (p.endedAt !== null && p.endedAt !== undefined && (typeof p.endedAt !== "string" || Number.isNaN(Date.parse(p.endedAt))))) {
      return NextResponse.json({ ok: false, error: "Each pass needs a cue id and a start time." }, { status: 400 });
    }
    passes.push({ programId: p.programId, startedAt: new Date(p.startedAt).toISOString(), endedAt: typeof p.endedAt === "string" ? new Date(p.endedAt).toISOString() : null });
  }
  const supabase = supabaseAdmin();
  let sessions;
  try {
    sessions = await fetchSessions(supabase, auth.eventId); // plan content only; contacts are not delivered
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't read the plan. Nothing was saved." }, { status: 503 });
  }
  const r = await saveRehearsal(supabase, auth.eventId, auth.userId, await getUserDisplayName(supabase, auth.userId).catch(() => null), { runId: body.runId.toLowerCase(), showId: body.showId, name, notes, passes }, sessions);
  if (!r.ok) return NextResponse.json({ ok: false, code: r.code, error: r.message }, { status: r.code === "disabled" ? 501 : r.code === "unknown_show" ? 404 : 503 });
  return NextResponse.json({ ok: true, created: r.created, eventsRecorded: r.eventsRecorded, note: r.eventsRecorded ? "Saved. This rehearsal is kept apart from the live show." : "The rehearsal run was saved but its timings could not be recorded." }, { status: r.created ? 201 : 200 });
}
