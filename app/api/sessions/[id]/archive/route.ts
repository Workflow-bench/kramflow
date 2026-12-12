import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { notEnabled } from "@/lib/server/db-errors";
import { deriveSessionLifecycle } from "@/lib/session-lifecycle";

// Inventory KF-021. Archive and cancel are RECORD FACTS on the show (session): they hide it from working lists and say
// why, and they can be undone. Neither deletes anything: issued versions, run records and the plan itself are kept, and
// restoring brings the show back exactly as it was. A show that is running cannot be archived or cancelled out from
// under the people running it.
const REASON_MIN = 3;
const REASON_MAX = 500;
const ACTIONS = ["archive", "restore", "cancel", "uncancel"] as const;
type Action = (typeof ACTIONS)[number];

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { eventId?: unknown; action?: unknown; reason?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  const action = ACTIONS.find((a) => a === body.action) as Action | undefined;
  if (!action) return NextResponse.json({ ok: false, error: "action must be archive, restore, cancel or uncancel." }, { status: 400 });
  const reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim() : "";
  if ((action === "archive" || action === "cancel") && (reason.length < REASON_MIN || reason.length > REASON_MAX)) {
    return NextResponse.json({ ok: false, code: "reason_required", error: `Say why (${REASON_MIN}–${REASON_MAX} characters).` }, { status: 400 });
  }

  const supabase = supabaseAdmin();
  const { data: session, error: readError } = await supabase.from("sessions").select("id, day_label, session_label").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
  if (readError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!session) return NextResponse.json({ ok: false, error: "That session isn't part of this event." }, { status: 404 });

  if (action === "archive" || action === "cancel") {
    const { data: live } = await supabase.from("live_state").select("active_session_id, paused_at, progress_by_session").eq("event_id", auth.eventId).single();
    if (live && live.active_session_id === id) {
      const progress = (live.progress_by_session as Record<string, { currentOrder: number | null } | undefined>)[id];
      const { count } = await supabase.from("programs").select("id", { count: "exact", head: true }).eq("event_id", auth.eventId).eq("session_id", id);
      const state = deriveSessionLifecycle({ currentOrder: progress?.currentOrder ?? null, itemCount: count ?? 0, pausedAt: live.paused_at as string | null });
      if (state === "live" || state === "on-hold") {
        return NextResponse.json({ ok: false, code: "running", error: "This show is running. Finish it first; then it can be archived or cancelled." }, { status: 409 });
      }
    }
  }

  const now = new Date().toISOString();
  const patch: Record<string, unknown> =
    action === "archive" ? { archived_at: now, archived_by_user_id: auth.userId, archive_reason: reason }
    : action === "restore" ? { archived_at: null, archived_by_user_id: null, archive_reason: null }
    : action === "cancel" ? { cancelled_at: now, cancel_reason: reason }
    : { cancelled_at: null, cancel_reason: null };
  const { error } = await supabase.from("sessions").update(patch).eq("id", id).eq("event_id", auth.eventId);
  if (error) {
    if (notEnabled(error)) return NextResponse.json({ ok: false, code: "disabled", error: "Archiving isn't switched on for this database yet. Nothing was changed." }, { status: 501 });
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const label = `${session.day_label} • ${session.session_label}`;
  await logActivityAs(supabase, auth.eventId, auth.userId, `session${action[0].toUpperCase()}${action.slice(1)}`, `${action === "archive" ? "Archived" : action === "restore" ? "Restored" : action === "cancel" ? "Cancelled" : "Un-cancelled"} "${label}"${reason ? `: ${reason}` : ""}`);
  return NextResponse.json({ ok: true, action });
}
