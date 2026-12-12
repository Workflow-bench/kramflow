import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";
import { missingColumn } from "@/lib/server/db-errors";
import { callMembership, deliverInvite, newInvite, NO_STORE, publicRow, refusal } from "@/lib/server/collaborator-membership";

// Collaborators (Settings 04). Who is in this event, and inviting people.
//   GET   the event owner (never a roster row), accepted members, and, for the owner only, pending and expired invitations with their copyable link. `serverTime` lets the page judge expiry by the server's clock.
//         `safe` says whether the database has the fenced membership functions; without them the page is read-only for membership changes (it never guesses a baseline).
//   POST  invite by email and role. The invitation is STORED first (one transaction in the database) and delivery is reported separately: a stored invitation is never called a failure because an email or an
//         account step failed. An invitation to an address that already has a pending one REPLACES it: the earlier link stops working. A member's address is refused.
// Changing a role, resending, revoking and removing are in ./[id] and ./[id]/resend, each against the version the person saw.
// An established account is never touched by an invitation (no password reset); an address with no account, or one still on its first temporary password, gets a temporary password through the existing onboarding path.
export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const admin = supabaseAdmin();
  let safe = true;
  let q = await admin.from("event_collaborators").select("id, user_id, role, invited_email, status, invite_token, invite_expires_at, created_at, version").eq("event_id", eventId).order("created_at", { ascending: true });
  if (q.error && missingColumn(q.error)) {
    safe = false;
    q = (await admin.from("event_collaborators").select("id, user_id, role, invited_email, status, invite_token, invite_expires_at, created_at").eq("event_id", eventId).order("created_at", { ascending: true })) as typeof q;
  }
  if (q.error) {
    console.error(q.error.code);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500, headers: NO_STORE });
  }
  const { data: ev } = await admin.from("events").select("owner_id").eq("id", eventId).maybeSingle();
  let ownerEmail: string | null = null;
  if (ev?.owner_id) {
    const u = await admin.auth.admin.getUserById(ev.owner_id as string);
    ownerEmail = u.data?.user?.email ?? null;
  }
  const isOwner = auth.role === "owner";
  // Only the owner manages invitations: another member sees the owner and the accepted members, never a pending address and never a token.
  const rows = (q.data ?? []).filter((c) => isOwner || c.status === "accepted").map((c) => ({ ...c, version: (c as { version?: number }).version ?? null, invite_token: isOwner ? c.invite_token : null }));
  return NextResponse.json({ ok: true, serverTime: new Date().toISOString(), yourRole: auth.role, safe, owner: { userId: ev?.owner_id ?? null, email: ownerEmail, you: ev?.owner_id === auth.userId }, collaborators: rows }, { headers: NO_STORE });
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  let body: { email?: unknown; role?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE }); }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const role = body.role === "editor" || body.role === "viewer" ? body.role : null;
  if (!email || email.length > 254 || !EMAIL.test(email) || !role) {
    return NextResponse.json({ ok: false, code: "invalid", errors: { email: !email || !EMAIL.test(email) || email.length > 254 ? "Enter a valid email address." : "" }, error: "A valid email address and a role (editor or viewer) are required. Nothing was sent." }, { status: 400, headers: NO_STORE });
  }
  const admin = supabaseAdmin();
  const { data: event, error: eventError } = await admin.from("events").select("name, owner_id").eq("id", eventId).single();
  if (eventError || !event) return NextResponse.json({ ok: false, error: "Event not found." }, { status: 404, headers: NO_STORE });
  const ownerUser = await admin.auth.admin.getUserById(event.owner_id as string);
  if (ownerUser.data?.user?.email?.toLowerCase() === email) return NextResponse.json({ ok: false, code: "owner", error: "That address belongs to the event owner. Nothing was sent." }, { status: 409, headers: NO_STORE });

  const { token, expiresAt } = newInvite();
  const r = await callMembership(admin, "collab_invite", { p_event_id: eventId, p_email: email, p_role: role, p_token: token, p_expires: expiresAt, p_by: auth.userId });
  if (r.kind === "response") return r.response;
  const refused = refusal(r.data, "invited");
  if (refused) return refused;
  const row = publicRow(r.data.row);
  if (!row || (r.data.status !== "created" && r.data.status !== "replaced")) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE });
  await logActivityAs(admin, eventId, auth.userId, "collaboratorInvite", `Invited ${email} as ${role}${r.data.status === "replaced" ? " (replaced an earlier invitation)" : ""}`);

  const inviterName = await getUserDisplayName(admin, auth.userId);
  const d = await deliverInvite(admin, { origin: new URL(request.url).origin, email, role, token, eventName: event.name as string, inviterName });
  return NextResponse.json({ ok: true, status: "pending", stored: true, replacedExisting: r.data.status === "replaced", invitation: row, delivery: d.delivery, emailSent: d.delivery === "sent", acceptUrl: d.acceptUrl }, { status: 201, headers: NO_STORE });
}
