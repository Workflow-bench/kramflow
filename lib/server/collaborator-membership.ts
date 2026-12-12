import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingFunction, missingColumn } from "@/lib/server/db-errors";
import { generateInviteToken, generateTempPassword, INVITE_EXPIRY_DAYS } from "@/lib/server/collaborator-invites";
import { sendCollaboratorInviteToExistingAccountEmail, sendCollaboratorTempPasswordEmail } from "@/lib/server/email";

// Settings 04: one place for the database's answers about a membership change and for sending an invitation. The decision (version, state, race) is made INSIDE the stored functions of
// 20261113090000_collaborators_membership_safety.sql under a row lock; this file only turns the answer into an HTTP answer and never includes a token, a password or an accept link in anything it logs.

export const NO_STORE = { "Cache-Control": "no-store" };
export type Public = { id: string; user_id: string | null; role: string; invited_email: string; status: string; invite_expires_at: string | null; created_at: string; version: number };
export const publicRow = (r: unknown): Public | undefined => {
  if (!r || typeof r !== "object") return undefined;
  const x = r as Record<string, unknown>;
  return { id: x.id as string, user_id: (x.user_id as string | null) ?? null, role: x.role as string, invited_email: x.invited_email as string, status: x.status as string, invite_expires_at: (x.invite_expires_at as string | null) ?? null, created_at: x.created_at as string, version: x.version as number };
};

export const newInvite = () => ({ token: generateInviteToken(), expiresAt: new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString() });

export async function callMembership(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<{ kind: "ok"; data: Record<string, unknown> } | { kind: "response"; response: NextResponse }> {
  const r = await db.rpc(fn, args);
  if (r.error) {
    if (missingFunction(r.error) || missingColumn(r.error)) return { kind: "response", response: NextResponse.json({ ok: false, code: "disabled", error: "Changing who has access isn't enabled on this database yet. Nothing was changed." }, { status: 501, headers: NO_STORE }) };
    console.error(r.error.code, r.error.message);
    return { kind: "response", response: NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE }) };
  }
  const data = (r.data ?? null) as Record<string, unknown> | null;
  if (!data || typeof data.status !== "string") return { kind: "response", response: NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE }) };
  return { kind: "ok", data };
}

/** The refusals every membership function can answer, with their own codes. `current` is the stored row, so the page can show it. */
export function refusal(data: Record<string, unknown>, what: string): NextResponse | null {
  const current = publicRow(data.row);
  const j = (status: number, code: string, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ ok: false, code, error, current, ...extra }, { status, headers: NO_STORE });
  switch (data.status) {
    case "conflict": return j(409, "collaborator_conflict", `This person's access was changed somewhere else since you opened it. Nothing was ${what}.`);
    case "not_found": return NextResponse.json({ ok: false, code: "collaborator_gone", error: "That person or invitation no longer exists. Nothing was changed." }, { status: 404, headers: NO_STORE });
    case "not_pending": return j(409, "collaborator_not_pending", "That invitation has already been accepted. Nothing was changed.");
    case "not_accepted": return j(409, "collaborator_not_accepted", "That person hasn't accepted yet, so their role can't be changed. Nothing was changed.");
    case "already_member": return j(409, "already_member", "That address already belongs to a member of this event. Nothing was changed.");
    case "concurrent": return j(409, "invite_concurrent", "Another invitation to that address was created at the same moment. Nothing was changed; refresh and check before sending another.");
    case "bad_role": return j(400, "bad_role", "The role must be editor or viewer.");
    default: return null;
  }
}

export type Delivery = "sent" | "not_configured" | "email_failed" | "account_failed";
/** Sends the invitation message for a stored invitation. Never throws: a stored invitation stays stored whatever happens here. An established account's password is never touched. */
export async function deliverInvite(admin: SupabaseClient, p: { origin: string; email: string; role: string; token: string; eventName: string; inviterName: string }): Promise<{ delivery: Delivery; acceptUrl: string }> {
  const acceptUrl = `${p.origin}/invite/${p.token}`;
  try {
    const { data: page, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error) return { delivery: "account_failed", acceptUrl };
    const found = page.users.find((u) => u.email?.toLowerCase() === p.email);
    const established = found && !found.app_metadata?.must_change_password ? found : null;
    if (established) {
      const r = await sendCollaboratorInviteToExistingAccountEmail({ to: p.email, eventName: p.eventName, role: p.role as "editor" | "viewer", inviterName: p.inviterName, acceptUrl });
      return { delivery: r.sent ? "sent" : r.reason === "not_configured" ? "not_configured" : "email_failed", acceptUrl };
    }
    // No usable account yet (or one that is still on its first temporary password): create or reissue that temporary password. This is the existing onboarding policy, unchanged.
    const temp = generateTempPassword();
    const { error: accountError } = found
      ? await admin.auth.admin.updateUserById(found.id, { password: temp, app_metadata: { must_change_password: true } })
      : await admin.auth.admin.createUser({ email: p.email, password: temp, email_confirm: true, app_metadata: { must_change_password: true } });
    if (accountError) { console.error(accountError.message); return { delivery: "account_failed", acceptUrl }; }
    const loginUrl = `${p.origin}/login?next=${encodeURIComponent(`/invite/${p.token}`)}&email=${encodeURIComponent(p.email)}`;
    const r = await sendCollaboratorTempPasswordEmail({ to: p.email, eventName: p.eventName, role: p.role as "editor" | "viewer", inviterName: p.inviterName, tempPassword: temp, loginUrl });
    return { delivery: r.sent ? "sent" : r.reason === "not_configured" ? "not_configured" : "email_failed", acceptUrl };
  } catch (e) {
    console.error(e instanceof Error ? e.message : "delivery failed");
    return { delivery: "email_failed", acceptUrl };
  }
}
