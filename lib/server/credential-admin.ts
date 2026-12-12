import "server-only";
import { NextResponse } from "next/server";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { NO_STORE } from "@/lib/server/integration-credentials";

// Settings 07: shared parsing and answers for the owner-only credential management routes. Operation-specific refusals are 400/404(with a code)/409 so the page can tell them from an ACCESS boundary (401/403/event-level 404).
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const EXPIRY_CHOICES = [30, 90, 180, 365] as const;
export const LABEL_MAX = 80;

export type Stored = { id: string; label: string; scopes: string[]; created_at: string; last_used_at: string | null; expires_at: string | null; revoked_at: string | null; version: number; rotated_from: string | null; replaced_by: string | null };
export type Rpc = { status?: string; credential?: Stored; previous?: Stored } | null;

export const json = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers: NO_STORE });
export const storageMissing = () => json(501, { ok: false, code: "storage_missing", error: "External API credentials aren't enabled on this database yet." });
export const failed = () => json(500, { ok: false, code: "failed", error: "Something went wrong. Nothing is known to have changed." });
export const badId = () => json(404, { ok: false, code: "credential_not_found", error: "That credential isn't available." });

/** A database error from a management call: not enabled yet (501) or an unknown failure (500, outcome unknown). */
export const dbError = (e: { code?: string; message?: string }) => (notEnabled(e) || missingFunction(e) ? storageMissing() : failed());

export const label = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && [...t].length <= LABEL_MAX && !/[\u0000-\u001f\u007f]/.test(t) ? t : null;
};

const REFUSALS: Record<string, [number, string, string]> = {
  stale: [409, "credential_stale", "This credential changed since you opened it. Review it and try again."],
  not_found: [404, "credential_not_found", "That credential isn't available."],
  revoked: [409, "revoked", "That credential is already revoked."],
  expired: [409, "expired", "That credential has expired. Create a new one instead."],
  not_rotatable: [409, "not_rotatable", "This credential can't be replaced. Revoke it and create a new read-only one."],
  conflict: [409, "attempt_conflict", "That request id was already used for something different. Nothing was changed."],
  limit: [409, "limit", "This event already has the maximum number of active credentials. Revoke one first."],
  invalid_label: [400, "invalid_label", "Name it in 1 to 80 characters, with no control characters."],
  invalid_expiry: [400, "invalid_expiry", "Choose one of the listed expiry options."],
  invalid: [400, "invalid", "The request was not valid. Nothing was changed."],
};
/** The answer for any status the database function reported other than success. */
export function refusal(status: string | undefined, current?: Stored): NextResponse {
  const r = status ? REFUSALS[status] : undefined;
  if (!r) return json(502, { ok: false, code: "unconfirmed", error: "The database did not confirm the change." });
  return json(r[0], { ok: false, code: r[1], error: r[2], ...(current ? { current } : {}) });
}
