import { NextResponse } from "next/server";
import { lockGuard } from "@/lib/server/row-locks";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { notEnabled } from "@/lib/server/db-errors";
import { casUpdateProgram } from "@/lib/server/program-write";

// Inventory KF-021: cancel a cue WITH a reason (it stays in the plan as "cut", it is never deleted), or bring it back.
// The status change and the reason are one write. Reinstating returns it to "draft" so it does not quietly become a
// confirmed live cue again.
//
// The transition is a VERSIONED write (lib/server/program-write.ts), the same contract as an ordinary save: the caller
// sends the version it saw, the row must still be at it, and the write stores version + 1. A stale cancel/reinstate is
// refused (409), and a stale open edit form can no longer overwrite the new status either (its own save now meets a
// newer version and goes through the field merge).
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { eventId?: unknown; reason?: unknown; restore?: unknown; version?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  const restore = body.restore === true;
  const reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim() : "";
  if (!restore && (reason.length < 3 || reason.length > 500)) return NextResponse.json({ ok: false, code: "reason_required", error: "Say why this cue is cancelled (3–500 characters)." }, { status: 400 });

  if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 0) {
    return NextResponse.json({ ok: false, error: "Missing version. Reload the cue sheet and try again." }, { status: 400 });
  }

  const supabase = supabaseAdmin();
  const locked = await lockGuard(supabase, auth.eventId, [id], auth.userId);
  if (locked) return locked;
  const patch = restore ? { status: "draft", cancelled_at: null, cancel_reason: null } : { status: "cut", cancelled_at: new Date().toISOString(), cancel_reason: reason };
  const cas = await casUpdateProgram(supabase, { id, eventId: auth.eventId, version: body.version, patch });
  if (cas.kind === "error") {
    if (notEnabled(cas.error)) return NextResponse.json({ ok: false, code: "disabled", error: "Recording cancellation reasons isn't switched on for this database yet. Nothing was changed." }, { status: 501 });
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if (cas.kind === "stale") {
    // Either the cue changed since this person saw it, or it is not part of this event: say which, without writing.
    const { data: still } = await supabase.from("programs").select("id").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
    if (!still) return NextResponse.json({ ok: false, error: "That cue isn't part of this event." }, { status: 404 });
    return NextResponse.json({ ok: false, code: "stale", error: `This cue changed since you opened it, so it wasn't ${restore ? "reinstated" : "cancelled"}. Reload the cue sheet and try again.` }, { status: 409 });
  }
  const data = [cas.row as { name: string }];
  await logActivityAs(supabase, auth.eventId, auth.userId, restore ? "programReinstate" : "programCancel", `${restore ? "Reinstated" : "Cancelled"} "${data[0].name}"${restore ? "" : `: ${reason}`}`);
  return NextResponse.json({ ok: true });
}
