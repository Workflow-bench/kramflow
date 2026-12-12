import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";
import { isUuid } from "@/lib/domain/auditoriums";
import { callMembership, deliverInvite, newInvite, NO_STORE, publicRow, refusal } from "@/lib/server/collaborator-membership";

// Resend ISSUES A REPLACEMENT LINK: the database swaps the token and the expiry under a row lock and the earlier link stops working at once. It is made against the version the owner saw, so a resend of an
// invitation that was accepted, revoked or already resent elsewhere is refused. It is a deliberate action: nothing in the product calls it while reconciling an unknown outcome.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  let b: { expectedVersion?: unknown } = {};
  try { b = await request.json(); } catch { return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE }); }
  if (!isUuid(id)) return NextResponse.json({ ok: false, code: "collaborator_gone", error: "That invitation no longer exists. Nothing was changed." }, { status: 404, headers: NO_STORE });
  if (typeof b.expectedVersion !== "number" || !Number.isInteger(b.expectedVersion) || b.expectedVersion < 1) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which version of the invitation this was made from. Nothing was changed." }, { status: 400, headers: NO_STORE });
  const admin = supabaseAdmin();
  const { token, expiresAt } = newInvite();
  const r = await callMembership(admin, "collab_resend", { p_event_id: eventId, p_id: id, p_expected_version: b.expectedVersion, p_token: token, p_expires: expiresAt });
  if (r.kind === "response") return r.response;
  const refused = refusal(r.data, "resent");
  if (refused) return refused;
  const row = publicRow(r.data.row);
  if (r.data.status !== "resent" || !row) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE });
  await logActivityAs(admin, eventId, auth.userId, "collaboratorInvite", `Resent the invitation to ${row.invited_email} (earlier link replaced)`);
  const { data: event } = await admin.from("events").select("name").eq("id", eventId).maybeSingle();
  const d = await deliverInvite(admin, { origin: new URL(request.url).origin, email: row.invited_email.toLowerCase(), role: row.role, token, eventName: (event?.name as string) ?? "this event", inviterName: await getUserDisplayName(admin, auth.userId) });
  return NextResponse.json({ ok: true, stored: true, invitation: row, delivery: d.delivery, emailSent: d.delivery === "sent", acceptUrl: d.acceptUrl }, { headers: NO_STORE });
}
