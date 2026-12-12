import { createHmac, timingSafeEqual } from "node:crypto";

// Authenticating connector events (KF-305). A webhook is processed only after its signature verifies against a secret that belongs to THAT connector, and only if its
// timestamp is fresh (so a captured request cannot be replayed later). Verification fails closed: any missing, malformed or mismatched piece is a refusal, and the reason
// returned is for logs, never echoed to the sender. Secrets are looked up server-side by reference; they are never stored in the payload, the config row or a log.
export const SIGNATURE_TOLERANCE_SECONDS = 300;
export type SignatureResult = { ok: true } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" | "no-secret" };

/** The string signed: `<timestamp>.<raw body>`. The raw bytes the sender signed, not a re-serialised copy. */
export const signedPayload = (timestamp: string, rawBody: string) => `${timestamp}.${rawBody}`;
export const sign = (secret: string, timestamp: string, rawBody: string) => createHmac("sha256", secret).update(signedPayload(timestamp, rawBody)).digest("hex");

/** Header form: `t=<unix seconds>,v1=<hex>`. More than one v1 is allowed so a secret can be rotated without dropping events. */
export function verifySignature(input: { header: string | null; rawBody: string; secrets: readonly string[]; nowMs: number; toleranceSeconds?: number }): SignatureResult {
  if (!input.header) return { ok: false, reason: "missing" };
  if (input.secrets.length === 0 || input.secrets.every((s) => !s)) return { ok: false, reason: "no-secret" };
  if (input.header.length > 1000 || input.rawBody.length > 1_000_000) return { ok: false, reason: "malformed" };
  const parts = input.header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2) ?? "";
  const sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3).toLowerCase());
  if (!/^\d{9,12}$/.test(t) || sigs.length === 0 || sigs.some((s) => !/^[0-9a-f]{64}$/.test(s))) return { ok: false, reason: "malformed" };
  const tolerance = (input.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS) * 1000;
  if (Math.abs(input.nowMs - Number(t) * 1000) > tolerance) return { ok: false, reason: "stale" };
  for (const secret of input.secrets) {
    if (!secret) continue;
    const want = Buffer.from(sign(secret, t, input.rawBody), "hex");
    for (const got of sigs) {
      const g = Buffer.from(got, "hex");
      if (g.length === want.length && timingSafeEqual(g, want)) return { ok: true };
    }
  }
  return { ok: false, reason: "mismatch" };
}
export const signatureHeader = (secret: string, nowMs: number, rawBody: string) => { const t = String(Math.floor(nowMs / 1000)); return `t=${t},v1=${sign(secret, t, rawBody)}`; };
