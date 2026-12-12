import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { appendRunEvents } from "@/lib/server/run-log";
import { CORRECTION_TYPES, type CorrectionType } from "@/lib/plan/execution-log";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// Inventory KF-143: correct the RECORD of what happened, with a new record. The original row is never changed (the table rejects
// updates), the show is never moved, and no device is ever triggered: this route has no access to live state at all. A replay
// is a new arrival and navigation is a jump; neither is a correction, and neither can be created here.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ["actualStart", "actualEnd", "note"] as const;

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "live.control");
  if (auth instanceof NextResponse) return auth;
  let body: { correctsEventId?: unknown; type?: unknown; field?: unknown; value?: unknown; reason?: unknown; factId?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body.correctsEventId !== "string" || !UUID.test(body.correctsEventId)) return NextResponse.json({ ok: false, error: "correctsEventId must be the id of the record to correct." }, { status: 400 });
  if (body.type === "replay" || body.type === "navigation") return NextResponse.json({ ok: false, code: "not_a_correction", error: "A replay is a new arrival at the cue and navigation is a jump. Use the live controls; they are recorded as what they are." }, { status: 400 });
  if (typeof body.type !== "string" || !(body.type in CORRECTION_TYPES)) return NextResponse.json({ ok: false, error: "type must be log-correction or compensating-action." }, { status: 400 });
  const type = body.type as CorrectionType;
  if (typeof body.field !== "string" || !(FIELDS as readonly string[]).includes(body.field)) return NextResponse.json({ ok: false, error: "field must be actualStart, actualEnd or note." }, { status: 400 });
  const reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim() : "";
  if (reason.length < 3 || reason.length > 500) return NextResponse.json({ ok: false, code: "reason_required", error: "Say why (3–500 characters)." }, { status: 400 });
  let value: string | null = null;
  if (body.field === "note") {
    value = typeof body.value === "string" ? body.value.replace(/\s+/g, " ").trim().slice(0, 1000) : null;
    if (!value) return NextResponse.json({ ok: false, error: "A note needs text." }, { status: 400 });
  } else {
    if (type === "compensating-action") return NextResponse.json({ ok: false, error: "A compensating action records what a person did; it cannot change a time. Use a log correction for a wrong time." }, { status: 400 });
    if (typeof body.value !== "string" || Number.isNaN(Date.parse(body.value))) return NextResponse.json({ ok: false, error: "value must be a date and time." }, { status: 400 });
    const ms = Date.parse(body.value);
    if (ms > Date.now() + 60_000) return NextResponse.json({ ok: false, error: "A recorded time can't be in the future." }, { status: 400 });
    value = new Date(ms).toISOString();
  }
  if (body.factId !== undefined && !(typeof body.factId === "string" && UUID.test(body.factId))) return NextResponse.json({ ok: false, error: "factId must be a UUID." }, { status: 400 });

  const supabase = supabaseAdmin();
  const { data: target, error } = await supabase.from("run_events").select("id, kind, run_id, occurrence_id, program_id, cue_name").eq("id", body.correctsEventId).eq("event_id", auth.eventId).maybeSingle();
  if (error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!target) return NextResponse.json({ ok: false, error: "That record isn't part of this event's log." }, { status: 404 });
  const t = target as { id: string; kind: string; run_id: string | null; occurrence_id: string | null; program_id: string | null; cue_name: string | null };
  if (t.kind === "correction") return NextResponse.json({ ok: false, code: "correct_the_original", error: "That is already a correction. Correct the original record instead." }, { status: 409 });
  if (body.field !== "note" && !(t.kind === "arrival" || t.kind === "departure")) return NextResponse.json({ ok: false, error: "Only an arrival or departure has a time to correct." }, { status: 400 });
  if (body.field === "actualStart" && t.kind !== "arrival") return NextResponse.json({ ok: false, error: "Correct a start on the arrival record." }, { status: 400 });
  if (body.field === "actualEnd" && t.kind !== "departure") return NextResponse.json({ ok: false, error: "Correct an end on the departure record." }, { status: 400 });

  const w = await appendRunEvents(
    supabase,
    { eventId: auth.eventId, runId: t.run_id, issueId: null, issueVersion: null, actorUserId: auth.userId, actorName: await getUserDisplayName(supabase, auth.userId).catch(() => null), clientId: null, commandId: (body.factId as string | undefined)?.toLowerCase() ?? null, correlationId: null },
    [{ kind: "correction", correctsEventId: t.id, occurrenceId: t.occurrence_id, programId: t.program_id, cueName: t.cue_name, reason, commandScoped: true, detail: { type, field: body.field, value } }]
  );
  if (!w.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "The execution log isn't installed on this database, so nothing was recorded." }, { status: 501 });
  if (!w.recorded) return NextResponse.json({ ok: false, error: "Couldn't record that. Try again." }, { status: 503 });
  return NextResponse.json({ ok: true, recorded: true, duplicate: w.count === 0, note: "Logged only. The show was not moved, nothing was re-run and no device was triggered. The original record is unchanged." });
}
