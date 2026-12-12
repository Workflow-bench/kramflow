import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Print freshness QR (KF-367). A printed page carries a QR that opens a PUBLIC check "is this paper still the latest?". The token names only the event, the issued version
// and the pack, and is signed, so it cannot be forged or widened to other data. The check answers current / newer / unknown and nothing else: no cue, name, contact or
// private text ever travels in the token or the answer. Without KRAMFLOW_FRESHNESS_SECRET the feature is disabled (no QR is printed, the route answers 404).
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const mac = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("base64url");
export const freshnessSecrets = (): string[] => [process.env.KRAMFLOW_FRESHNESS_SECRET, process.env.KRAMFLOW_FRESHNESS_SECRET_PREVIOUS].filter((s): s is string => !!s);
export const freshnessEnabled = () => freshnessSecrets().length > 0;
export interface FreshnessClaim { eventId: string; issue: number; pack: string }

export function makeFreshnessToken(c: FreshnessClaim, secret = freshnessSecrets()[0]): string | null {
  if (!secret || !/^[0-9a-f-]{8,64}$/i.test(c.eventId) || !Number.isInteger(c.issue) || c.issue < 1 || !/^[a-z-]{1,24}$/.test(c.pack)) return null;
  const body = b64(JSON.stringify([c.eventId, c.issue, c.pack]));
  return `${body}.${mac(secret, body)}`;
}
export function readFreshnessToken(token: string, secrets = freshnessSecrets()): FreshnessClaim | null {
  if (token.length > 400) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const ok = secrets.some((s) => { const a = Buffer.from(mac(s, body)), b = Buffer.from(sig); return a.length === b.length && timingSafeEqual(a, b); });
  if (!ok) return null;
  try {
    const [eventId, issue, pack] = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return typeof eventId === "string" && Number.isInteger(issue) && typeof pack === "string" ? { eventId, issue, pack } : null;
  } catch { return null; }
}
