import { NextResponse } from "next/server";
import { resolveInvite } from "@/lib/server/collaborator-invites";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";
import { requirePasswordCurrent } from "@/lib/server/require-auth";
import { missingFunction } from "@/lib/server/db-errors";

// The only place a pending event_collaborators row ever becomes an accepted
// one. Requires a real signed-in session (not just a valid token) — the
// token alone only proves "this invite exists," not "this visitor is the
// person it was sent to"; that's why it's cross-checked against the
// session's own email below rather than trusted from the URL.
//
// Audit remediation KF-002 / R2 (Codex Phase 1 review): this route used to
// do its own raw getUser() and stop there, on the theory that accepting an
// invite addressed to this exact email was a narrow, structurally-safe
// exception to the must_change_password boundary — the same category as
// login/logout/set-password. Codex correctly rejected that: the master
// remediation contract and the original Fix Guide both require invitation
// acceptance to fail until the temporary password is replaced, and
// matching the invite's email does not satisfy "replaced the temporary
// password." A flagged session must be able to log in, log out, and set a
// new password — nothing else, membership acceptance included. Checked
// here, before resolveInvite() ever runs, so a flagged caller learns
// nothing about the token's validity either.
export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "You need to be logged in to accept an invite." }, { status: 401 });
  }
  const blocked = requirePasswordCurrent(user);
  if (blocked) return blocked;

  // The decision (still pending, not expired, addressed to THIS account, not already a member) is made INSIDE the database under a lock on the invitation row, so accept versus revoke or resend is serialised there:
  // a revoked or replaced link finds no row. Accepting also removes any scoped grant left over for this person in this event, so a new invitation never restores an old right.
  const admin = supabaseAdmin();
  const fn = await admin.rpc("collab_accept", { p_token: token, p_user_id: user.id, p_email: user.email ?? "" });
  if (fn.error && missingFunction(fn.error)) return legacyAccept(token, user);
  if (fn.error) { console.error(fn.error.code); return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 }); }
  const j = fn.data as { status?: string; event_id?: string; invited_email?: string } | null;
  switch (j?.status) {
    case "accepted": {
      const { data: ev } = await admin.from("events").select("id, name").eq("id", j.event_id as string).maybeSingle();
      return NextResponse.json({ ok: true, eventId: ev?.id ?? j.event_id, eventName: ev?.name ?? "" });
    }
    case "not_found": return NextResponse.json({ ok: false, error: "This invite isn't recognized. It may have been revoked or replaced by a newer link." }, { status: 404 });
    case "expired": return NextResponse.json({ ok: false, error: "This invite has expired. Ask the event owner to send a new one." }, { status: 404 });
    case "already_accepted": return NextResponse.json({ ok: false, error: "This invite has already been accepted." }, { status: 404 });
    case "already_member": return NextResponse.json({ ok: false, error: "You're already a collaborator on this event." }, { status: 409 });
    case "wrong_account": return NextResponse.json({ ok: false, error: `This invite was sent to ${j.invited_email}, but you're logged in as ${user.email}.` }, { status: 403 });
    default: return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
}

// A database without the fenced functions: the earlier behaviour, now a conditional update (still pending, same token) so a revoked or replaced invitation cannot be accepted by a stale link.
async function legacyAccept(token: string, user: { id: string; email?: string | null }) {
  const resolved = await resolveInvite(token);
  if (!resolved.ok) {
    const messages: Record<typeof resolved.reason, string> = {
      not_found: "This invite isn't recognized.",
      expired: "This invite has expired. Ask the event owner to send a new one.",
      already_accepted: "This invite has already been accepted.",
    };
    return NextResponse.json({ ok: false, error: messages[resolved.reason] }, { status: 404 });
  }

  const { invite, event } = resolved;
  if (invite.invited_email.toLowerCase() !== user.email?.toLowerCase()) {
    return NextResponse.json(
      { ok: false, error: `This invite was sent to ${invite.invited_email}, but you're logged in as ${user.email}.` },
      { status: 403 }
    );
  }

  const admin = supabaseAdmin();
  // invite_token is deliberately left in place, not nulled — resolveInvite()
  // already refuses any further action on an accepted row (the
  // already_accepted branch above), so there's nothing left for the token
  // to authorize. Keeping it is what lets a stale/reused link resolve to
  // "this invite has already been accepted" instead of "not recognized,"
  // which read as if the link were simply wrong rather than already used
  // (QA finding: nulling it made the already_accepted branch unreachable).
  const { data: changed, error } = await admin
    .from("event_collaborators")
    .update({
      user_id: user.id,
      status: "accepted",
      accepted_at: new Date().toISOString(),
    })
    .eq("id", invite.id)
    .eq("status", "pending")
    .eq("invite_token", token)
    .select("id");
  // A pre-existing accepted row for this (event, user) pair — from being
  // invited, removed, and invited again under a still-live old token, say —
  // would collide with the event_id,user_id unique constraint. Surface it
  // as "already a member" rather than a raw 500.
  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ ok: false, error: "You're already a collaborator on this event." }, { status: 409 });
    }
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }

  if (!changed?.length) return NextResponse.json({ ok: false, error: "This invite isn't recognized. It may have been revoked or replaced by a newer link." }, { status: 404 });
  return NextResponse.json({ ok: true, eventId: event.id, eventName: event.name });
}
