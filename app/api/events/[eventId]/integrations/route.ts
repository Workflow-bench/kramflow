import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { CREATABLE_SCOPES, NO_STORE, createIntegrationToken, hashIntegrationToken } from "@/lib/server/integration-credentials";
import { EXPIRY_CHOICES, UUID, dbError, json, label as cleanLabel, refusal, type Rpc } from "@/lib/server/credential-admin";
import { notEnabled } from "@/lib/server/db-errors";

// GET  : the event's credentials (owner only). Metadata ONLY: never a token, a digest or anything derived from one. Active, expired, revoked and legacy ones are all listed; the page decides what to show.
// POST : create a READ-ONLY (state:read) credential. Settings 07 deliberate contract change: the old blanket 403 coming_soon also blocked this safe case. Live control stays unavailable: a caller-supplied
//        live:control or any unknown scope is refused here, the database refuses it again, and the control actions stay gated in the v1 actions route.
//        Body { attemptId (stable uuid), label, expiresInDays (30|90|180|365|null) }. The same attemptId with the same body is a REPLAY: it adds nothing and can never return the secret again.
const COLUMNS = "id, event_id, label, scopes, created_at, last_used_at, expires_at, revoked_at, version, rotated_from, replaced_by, attempt_id";

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().from("integration_credentials").select(COLUMNS).eq("event_id", auth.eventId).order("created_at", { ascending: false }).limit(200);
  if (error) {
    if (notEnabled(error)) return json(501, { ok: false, code: "storage_missing", error: "External API credentials aren't enabled on this database yet." });
    return json(503, { ok: false, code: "unavailable", error: "Could not load integrations" });
  }
  return NextResponse.json({ ok: true, credentials: data ?? [], serverNow: new Date().toISOString() }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as { attemptId?: unknown; label?: unknown; expiresInDays?: unknown; scopes?: unknown } | null;
  if (!b || typeof b !== "object") return json(400, { ok: false, code: "invalid", error: "The request was not valid. Nothing was created." });
  // Least privilege: the only ability that can be requested is the one that can be granted.
  if (b.scopes !== undefined && !(Array.isArray(b.scopes) && b.scopes.length === CREATABLE_SCOPES.length && b.scopes.every((s, i) => s === CREATABLE_SCOPES[i]))) {
    return json(400, { ok: false, code: "scope_not_allowed", error: "Only read-only access (state:read) can be granted. Live control is not available." });
  }
  if (typeof b.attemptId !== "string" || !UUID.test(b.attemptId)) return json(400, { ok: false, code: "invalid", error: "The request needs a stable attempt id. Nothing was created." });
  const lab = cleanLabel(b.label);
  if (!lab) return json(400, { ok: false, code: "invalid_label", error: "Name it in 1 to 80 characters, with no control characters.", errors: { label: "Name it in 1 to 80 characters." } });
  const days = b.expiresInDays === null ? null : typeof b.expiresInDays === "number" && (EXPIRY_CHOICES as readonly number[]).includes(b.expiresInDays) ? b.expiresInDays : undefined;
  if (days === undefined) return json(400, { ok: false, code: "invalid_expiry", error: "Choose one of the listed expiry options.", errors: { expiresInDays: "Choose an expiry option." } });

  const token = createIntegrationToken();
  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc("integration_credential_create", { p_event: auth.eventId, p_actor: auth.userId, p_attempt: b.attemptId, p_label: lab, p_token_hash: hashIntegrationToken(token), p_expires_in_days: days });
  if (error) return dbError(error);
  const r = data as Rpc;
  if (r?.status === "replay" && r.credential) {
    // The raw token was never stored, so a replay can confirm the credential exists but cannot give the secret back.
    return json(200, { ok: true, replay: true, secretAvailable: false, credential: r.credential, message: "This request already created the credential. Its secret was shown once and cannot be shown again." });
  }
  if (r?.status !== "ok" || !r.credential) return refusal(r?.status, r?.credential);
  await logActivityAs(admin, auth.eventId, auth.userId, "integrationCreate", `Created read-only credential "${r.credential.label}" (${r.credential.id})`);
  return NextResponse.json({ ok: true, replay: false, secretAvailable: true, credential: r.credential, token }, { status: 201, headers: NO_STORE });
}
