import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { appendRunEvents, currentRunContext } from "@/lib/server/run-log";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// Inventory KF-140: record that a cue was called to STANDBY, or that a department RESPONDED. These are statements by people,
// kept apart from the Go (the live command) and from anything a device did. Neither moves the show or touches live state.
// "observed" (a device or integration reported an effect) cannot be recorded by a person: no device integration is connected,
// and letting a human type one would make a claim look like a measurement.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "live.call");
  if (auth instanceof NextResponse) return auth;
  let body: { kind?: unknown; programId?: unknown; department?: unknown; note?: unknown; factId?: unknown; clientId?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (body.kind === "observed") {
    return NextResponse.json({ ok: false, code: "no_integration", error: "No device or integration is connected, so nothing can be recorded as observed. A person's answer is recorded as a response." }, { status: 501 });
  }
  if (body.kind !== "standby" && body.kind !== "response") return NextResponse.json({ ok: false, error: "kind must be standby or response." }, { status: 400 });
  if (typeof body.programId !== "string" || !UUID.test(body.programId)) return NextResponse.json({ ok: false, error: "programId must be a cue id." }, { status: 400 });
  const department = typeof body.department === "string" ? body.department.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  if (body.kind === "response" && department.length < 2) return NextResponse.json({ ok: false, code: "department_required", error: "Say which department responded." }, { status: 400 });
  const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, 500) : null;
  if (body.factId !== undefined && !(typeof body.factId === "string" && UUID.test(body.factId))) return NextResponse.json({ ok: false, error: "factId must be a UUID." }, { status: 400 });

  const supabase = supabaseAdmin();
  const { data: cue, error: cueError } = await supabase.from("programs").select("id, name, session_id").eq("id", body.programId).eq("event_id", auth.eventId).maybeSingle();
  if (cueError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!cue) return NextResponse.json({ ok: false, error: "That cue isn't part of this event." }, { status: 404 });
  const run = await currentRunContext(supabase, auth.eventId);
  if (!run.ok) return NextResponse.json({ ok: false, error: "Couldn't tell which run is live, so nothing was recorded. Try again." }, { status: 503 });
  const w = await appendRunEvents(
    supabase,
    { eventId: auth.eventId, runId: run.runId, issueId: run.issueId, issueVersion: run.issueVersion, actorUserId: auth.userId, actorName: await getUserDisplayName(supabase, auth.userId).catch(() => null), clientId: typeof body.clientId === "string" ? body.clientId.slice(0, 40) : null, commandId: (body.factId as string | undefined)?.toLowerCase() ?? null, correlationId: null },
    [{ kind: body.kind, programId: cue.id, cueName: cue.name, department: department || null, note, commandScoped: true, detail: { statement: "by a person", inShow: run.showId === cue.session_id } }]
  );
  if (!w.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "The execution log isn't installed on this database, so this wasn't recorded." }, { status: 501 });
  if (!w.recorded) return NextResponse.json({ ok: false, error: "Couldn't record that. Try again." }, { status: 503 });
  return NextResponse.json({ ok: true, recorded: true, duplicate: w.count === 0 });
}
