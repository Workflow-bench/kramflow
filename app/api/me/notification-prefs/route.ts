import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";

// GET/PUT ?eventId= : a person's OWN quiet hours and escalation wait for one event (KF-127). Never another person's. Minutes are minutes after midnight in `timezone`.
const NO_STORE = { "Cache-Control": "no-store" };
const mins = (v: unknown) => v === null || v === undefined ? null : typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1439 ? v : Number.NaN;

export async function GET(request: Request) {
  const auth = await requireEventAccess(new URL(request.url).searchParams.get("eventId"), "viewer");
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().from("notification_prefs").select("quiet_start, quiet_end, timezone, escalate_after_minutes").eq("event_id", auth.eventId).eq("user_id", auth.userId).maybeSingle();
  if (error) return notEnabled(error) ? NextResponse.json({ ok: true, enabled: false }, { headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't read your settings." }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled: true, prefs: data ?? null }, { headers: NO_STORE });
}

export async function PUT(request: Request) {
  const auth = await requireEventAccess(new URL(request.url).searchParams.get("eventId"), "viewer");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  const qs = mins(b.quietStart), qe = mins(b.quietEnd);
  if (Number.isNaN(qs) || Number.isNaN(qe)) return NextResponse.json({ ok: false, error: "Quiet hours are minutes after midnight, 0 to 1439." }, { status: 400, headers: NO_STORE });
  if ((qs === null) !== (qe === null)) return NextResponse.json({ ok: false, error: "Set both the start and the end of quiet hours, or neither." }, { status: 400, headers: NO_STORE });
  const tz = typeof b.timezone === "string" ? b.timezone : null;
  if (tz !== null) { try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); } catch { return NextResponse.json({ ok: false, error: "That time zone isn't recognised." }, { status: 400, headers: NO_STORE }); } }
  const esc = b.escalateAfterMinutes === null || b.escalateAfterMinutes === undefined ? null : b.escalateAfterMinutes;
  if (esc !== null && !(typeof esc === "number" && Number.isInteger(esc) && esc >= 1 && esc <= 240)) return NextResponse.json({ ok: false, error: "Escalation wait is 1 to 240 minutes." }, { status: 400, headers: NO_STORE });
  const { error } = await supabaseAdmin().from("notification_prefs").upsert({ user_id: auth.userId, event_id: auth.eventId, quiet_start: qs, quiet_end: qe, timezone: tz, escalate_after_minutes: esc, updated_at: new Date().toISOString() }, { onConflict: "user_id,event_id" });
  if (error) return notEnabled(error) ? NextResponse.json({ ok: false, code: "disabled", error: "This isn't enabled on this database yet." }, { status: 501, headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't save. Nothing changed." }, { status: 500, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
