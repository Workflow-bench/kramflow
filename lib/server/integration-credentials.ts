import "server-only";
import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { checkCredential, checkFailures, noteFailure } from "@/lib/server/api-rate-limit";

export const INTEGRATION_SCOPES = ["state:read", "live:control"] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];
/** The only ability a NEW credential may have. Live control stays gated (see the actions route); no caller input can widen this. */
export const CREATABLE_SCOPES = ["state:read"] as const;
export const NO_STORE = { "Cache-Control": "no-store" } as const;
const TOKEN_SHAPE = /^kf_live_[A-Za-z0-9_-]{20,200}$/;
const TOUCH_MS = 1500;

export function createIntegrationToken(): string {
  return `kf_live_${randomBytes(32).toString("base64url")}`;
}

export function hashIntegrationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The bearer token of a request, or null. Only the Authorization header is read: never a URL, a cookie or the body. Bounded and shape-checked before any lookup. */
export function bearerToken(request: Request): string | null {
  const h = request.headers.get("authorization");
  if (!h || h.length > 300) return null;
  const m = /^Bearer ([^\s]+)$/i.exec(h.trim());
  return m && TOKEN_SHAPE.test(m[1]) ? m[1] : null;
}

const unauthorized = () => NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": "Bearer" } });

/**
 * Authenticate an external request for one event and scope. Revoked, expired (judged on the DATABASE clock), malformed, wrong-event and insufficient-scope keys are all the same 401.
 * Use metadata is written best-effort, bounded in time and in frequency; a failure never turns a valid request into a refusal and never writes a false 'never used'.
 * It records the last AUTHORIZED request (the key was accepted), not a completed read.
 */
export async function requireIntegrationCredential(request: Request, eventId: string, scope: IntegrationScope) {
  const blockedEarly = checkFailures(request, eventId);
  if (blockedEarly) return blockedEarly;
  const token = bearerToken(request);
  if (!token) { noteFailure(request, eventId); return unauthorized(); }

  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc("integration_credential_authenticate", { p_hash: hashIntegrationToken(token), p_event: eventId, p_scope: scope });
  const row = data as { status?: string; id?: string; event_id?: string; label?: string } | null;
  if (error) return NextResponse.json({ ok: false, error: "Could not check this key right now. Try again.", code: "auth_unavailable" }, { status: 503, headers: NO_STORE });
  if (!row || row.status !== "ok" || typeof row.id !== "string" || row.event_id !== eventId) { noteFailure(request, eventId); return unauthorized(); }

  const limited = checkCredential(row.id);
  if (limited.response) return limited.response;
  // The query builder is lazy: it only runs when it is awaited. Await it, but never longer than TOUCH_MS and never let it throw.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(admin.rpc("integration_credential_touch", { p_id: row.id })).then(() => undefined, () => undefined),
      new Promise<void>((r) => { timer = setTimeout(r, TOUCH_MS); }),
    ]);
  } finally { clearTimeout(timer); }
  return { id: row.id, eventId, label: String(row.label ?? ""), rateHeaders: limited.headers };
}
