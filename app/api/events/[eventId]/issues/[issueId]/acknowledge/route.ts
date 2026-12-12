import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { recordAck } from "@/lib/server/acknowledgements";
import { logActivityAs } from "@/lib/server/activity-log";

// Inventory KF-120. A member says they OPENED or ACKNOWLEDGED one issued version. "Delivered" is never claimed by the
// client: the server records it when it serves the version (GET /acknowledgements). Every member may acknowledge their
// own: it grants nothing and changes nothing about the show. Repeats are harmless (states only move forward).
const ISSUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; issueId: string }> }) {
  const { eventId, issueId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  if (!ISSUE_ID.test(issueId)) return NextResponse.json({ ok: false, error: "That isn't an issued version." }, { status: 400 });
  let body: { state?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    /* handled below */
  }
  if (body.state !== "opened" && body.state !== "acknowledged") return NextResponse.json({ ok: false, error: "state must be 'opened' or 'acknowledged'." }, { status: 400 });
  const supabase = supabaseAdmin();
  const r = await recordAck(supabase, { eventId: auth.eventId, issueId: issueId.toLowerCase(), userId: auth.userId, state: body.state });
  if (!r.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "Acknowledgements aren't enabled on this database yet." }, { status: 501 });
  if (!r.ok) return NextResponse.json({ ok: false, code: r.reason, error: r.message }, { status: r.reason === "not-found" ? 404 : 500 });
  // The act of acknowledging is audited once; reopening or repeating it is not.
  if (r.value.changed && r.value.state === "acknowledged") await logActivityAs(supabase, auth.eventId, auth.userId, "acknowledge", "Acknowledged an issued plan version");
  return NextResponse.json({ ok: true, state: r.value.state, changed: r.value.changed });
}
