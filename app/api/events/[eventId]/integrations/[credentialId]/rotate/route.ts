import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { createIntegrationToken, hashIntegrationToken, NO_STORE } from "@/lib/server/integration-credentials";
import { UUID, badId, dbError, json, refusal, type Rpc } from "@/lib/server/credential-admin";

// POST {attemptId, version} : replace a read-only credential's secret without changing what it may do (inventory KF-289).
// ONE database transaction: the original active row is locked and checked against the version the owner confirmed, a replacement with the same label, abilities and expiry is created and the original is revoked.
// Either both happen or neither. A repeat of the same attemptId is a REPLAY: it mints nothing, installs no second secret and says the secret cannot be shown again (only a digest is stored).
// A revoked, expired or control-capable credential cannot be rotated into new access. Nothing secret is written to the audit trail.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; credentialId: string }> }) {
  const { eventId, credentialId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  if (!UUID.test(credentialId)) return badId();
  const b = (await request.json().catch(() => null)) as { attemptId?: unknown; version?: unknown } | null;
  if (typeof b?.attemptId !== "string" || !UUID.test(b.attemptId) || !(typeof b.version === "number" && Number.isInteger(b.version) && b.version >= 1 && b.version < 2_000_000_000)) {
    return json(400, { ok: false, code: "invalid", error: "The request needs a stable attempt id and the credential version you confirmed. Nothing was changed." });
  }
  const token = createIntegrationToken();
  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc("integration_credential_rotate", { p_event: auth.eventId, p_actor: auth.userId, p_id: credentialId, p_version: b.version, p_attempt: b.attemptId, p_token_hash: hashIntegrationToken(token) });
  if (error) return dbError(error);
  const r = data as Rpc;
  if (r?.status === "replay" && r.credential) {
    return json(200, { ok: true, replay: true, secretAvailable: false, credential: r.credential, previous: r.previous ?? null, message: "This request already replaced the credential. The new secret was shown once and cannot be shown again." });
  }
  if (r?.status !== "ok" || !r.credential || !r.previous) return refusal(r?.status, r?.credential);
  await logActivityAs(admin, auth.eventId, auth.userId, "integrationRotate", `Replaced credential "${r.credential.label}" (${r.previous.id} by ${r.credential.id})`);
  return NextResponse.json({ ok: true, replay: false, secretAvailable: true, credential: r.credential, previous: r.previous, token }, { headers: NO_STORE });
}
