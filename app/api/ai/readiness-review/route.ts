import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { aiErrorResponse, guardAi } from "@/lib/server/ai-guard";
import { runStructured } from "@/lib/server/ai";
import { applyContactDelivery } from "@/lib/data/sessions";
import { supabaseAdmin } from "@/lib/supabase/server";
import { checkExplanations, explanationSchema } from "@/lib/ai/verify";
import { buildExplainPrompt, EXPLAIN_SYSTEM, ruleFindings } from "@/lib/ai/preflight-rules";
import { buildReviewPrompt, READINESS_REVIEW_SYSTEM, readinessReviewSchema, type ReviewItem } from "@/lib/ai/readiness-review";

const MAX_ITEMS = 1000;

// POST { eventId, sessionId } — read-only AI review of one session's stored
// cue sheet. Reads the rows itself rather than trusting a client-supplied
// copy, and drops presenter phone numbers (only whether one exists is sent).
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "viewer");
  if (auth instanceof NextResponse) return auth;
  if (typeof body.sessionId !== "string" || !body.sessionId) {
    return NextResponse.json({ ok: false, error: "sessionId is required" }, { status: 400 });
  }

  const blocked = await guardAi(auth.userId, "readiness-review");
  if (blocked) return blocked;

  const admin = supabaseAdmin();
  const { data: session } = await admin
    .from("sessions")
    .select("day_label, session_label")
    .eq("event_id", auth.eventId)
    .eq("id", body.sessionId)
    .maybeSingle();
  if (!session) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });

  const { data: rows, error } = await admin
    .from("programs")
    .select(
      "id, sort_order, type, name, section_label, presenter, presenter_contact, duration, start_time, end_time, audio_mics, audio_track, video_sidescreen, video_ppt_needed, backdrop, remarks, presenter_requirement, status, time_is_computed, auditorium_id, partition_id"
    )
    .eq("event_id", auth.eventId)
    .eq("session_id", body.sessionId)
    .order("sort_order", { ascending: true })
    .limit(MAX_ITEMS + 1);
  if (error) return NextResponse.json({ ok: false, error: "Couldn't load the cue sheet." }, { status: 500 });
  if (!rows || rows.length === 0) {
    return NextResponse.json({ ok: false, error: "This session has no items to review." }, { status: 422 });
  }
  if (rows.length > MAX_ITEMS) {
    return NextResponse.json({ ok: false, error: `Too many items to review at once (limit ${MAX_ITEMS}).` }, { status: 413 });
  }

  // Whether a contact EXISTS is all the model is ever told (never the contact). After the contact moves to its restricted
  // table the row column is empty, so presence is read through the same delivery rule as everywhere else.
  await applyContactDelivery(admin, auth.eventId, rows as { id: string; presenter_contact: string | null }[], "include");
  const items: ReviewItem[] = rows.map((r) => ({
    order: r.sort_order,
    type: r.type,
    name: r.name,
    section: r.section_label,
    presenter: r.presenter,
    has_presenter_contact: Boolean(r.presenter_contact),
    duration: r.duration,
    start_time: r.start_time,
    end_time: r.end_time,
    audio_mics: r.audio_mics,
    audio_track: r.audio_track,
    video_sidescreen: r.video_sidescreen,
    video_ppt_needed: r.video_ppt_needed,
    backdrop: r.backdrop,
    remarks: r.remarks,
    presenter_requirement: r.presenter_requirement,
    status: r.status,
    time_is_computed: r.time_is_computed ?? false,
    auditorium_id: r.auditorium_id ?? null,
    partition_id: r.partition_id ?? null,
  }));

  // KF-332: the RULES decide what is a finding and how serious it is. They are returned whether or not the model answers. The model may only explain a rule finding (anything else it
  // says about the rules is rejected) and may add clearly separate suggestions, which are never rule findings and never block anything.
  const rules = ruleFindings(items);
  const label = `${session.day_label} • ${session.session_label}`;
  const names = new Map(items.map((i) => [i.order, i.name]));
  const asItems = (orders: number[]) => orders.filter((o) => names.has(o)).map((o) => ({ order: o, name: names.get(o)! }));
  let explanations = new Map<string, string>();
  let rejectedExplanations = 0;
  let aiProblem: { status: number; error: string } | null = null;
  let review: Awaited<ReturnType<typeof runStructured<typeof readinessReviewSchema>>> | null = null;
  try {
    if (rules.length > 0) {
      const ex = await runStructured({ system: EXPLAIN_SYSTEM, prompt: buildExplainPrompt(label, rules, items), schema: explanationSchema, maxTokens: 4000, effort: "low" });
      const checked = checkExplanations(rules, ex.explanations);
      explanations = new Map(checked.explained.map((e) => [e.finding.id, e.explanation]));
      rejectedExplanations = checked.rejected.length;
    }
    review = await runStructured({ system: READINESS_REVIEW_SYSTEM, prompt: buildReviewPrompt(label, items), schema: readinessReviewSchema, maxTokens: 8000, effort: "medium" });
  } catch (err) {
    const r = aiErrorResponse(err);
    aiProblem = { status: r.status, error: String((await r.clone().json().catch(() => ({}))).error ?? "The AI part could not run.") };
    if (rules.length === 0) return r; // nothing deterministic to show: the same answer as before
  }
  return NextResponse.json({
    ok: true,
    // The rules' findings: authoritative. `explanation` is the model's words about a rule finding, or null.
    ruleFindings: rules.map((f) => ({ id: f.id, severity: f.severity, title: f.title, explanation: explanations.get(f.id) ?? null, items: asItems(f.items) })),
    rejectedExplanations,
    aiProblem,
    summary: review?.summary ?? "",
    // Model suggestions, kept apart from the rules. Order numbers are checked against the real ones so a hallucinated reference can't point at an item that isn't there.
    findings: (review?.findings ?? []).slice(0, 12).map((f) => ({ severity: f.severity, title: f.title, detail: f.detail, items: asItems(f.item_orders) })),
  });
}
