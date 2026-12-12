import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { UUID, badId, dbError, json, label as cleanLabel, refusal, type Rpc } from "@/lib/server/credential-admin";

// DELETE {version} : revoke THIS credential, only if it is still at the version the owner confirmed. One locked, conditional change in the database.
//   200 {ok, credential}                         revoked now
//   200 {ok, alreadyRevoked:true, credential}    it was already revoked: nothing changed now (reported honestly, not as a failure)
//   409 credential_stale                         it changed since it was opened: review and try again
//   Revoking stops FUTURE requests with that key. A request already authorized is not undone.
// PATCH  {version, label} : rename. Conditional on the version; it can never change what the credential may do. The id and the secret stay the same.
const vers = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v < 2_000_000_000 ? v : null);
type Ctx = { params: Promise<{ eventId: string; credentialId: string }> };

export async function DELETE(request: Request, { params }: Ctx) {
  const { eventId, credentialId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  if (!UUID.test(credentialId)) return badId();
  const b = (await request.json().catch(() => null)) as { version?: unknown } | null;
  const version = vers(b?.version);
  if (version === null) return json(400, { ok: false, code: "invalid", error: "Say which version of the credential you confirmed. Nothing was revoked." });
  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc("integration_credential_revoke", { p_event: auth.eventId, p_id: credentialId, p_version: version });
  if (error) return dbError(error);
  const r = data as Rpc;
  if (r?.status === "already_revoked" && r.credential) return json(200, { ok: true, alreadyRevoked: true, credential: r.credential });
  if (r?.status !== "ok" || !r.credential) return refusal(r?.status, r?.credential);
  await logActivityAs(admin, auth.eventId, auth.userId, "integrationRevoke", `Revoked credential "${r.credential.label}" (${r.credential.id})`);
  return json(200, { ok: true, credential: r.credential });
}

export async function PATCH(request: Request, { params }: Ctx) {
  const { eventId, credentialId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  if (!UUID.test(credentialId)) return badId();
  const b = (await request.json().catch(() => null)) as { version?: unknown; label?: unknown; scopes?: unknown } | null;
  if (b && b.scopes !== undefined) return json(400, { ok: false, code: "scope_not_allowed", error: "Renaming cannot change what a credential may do." });
  const version = vers(b?.version);
  const lab = cleanLabel(b?.label);
  if (version === null) return json(400, { ok: false, code: "invalid", error: "Say which version of the credential you are renaming. Nothing was changed." });
  if (!lab) return json(400, { ok: false, code: "invalid_label", error: "Name it in 1 to 80 characters, with no control characters.", errors: { label: "Name it in 1 to 80 characters." } });
  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc("integration_credential_rename", { p_event: auth.eventId, p_id: credentialId, p_version: version, p_label: lab });
  if (error) return dbError(error);
  const r = data as Rpc;
  if (r?.status !== "ok" || !r.credential) return refusal(r?.status, r?.credential);
  await logActivityAs(admin, auth.eventId, auth.userId, "integrationRename", `Renamed credential (${r.credential.id})`);
  return json(200, { ok: true, credential: r.credential });
}
