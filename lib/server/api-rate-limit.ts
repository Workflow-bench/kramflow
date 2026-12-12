import "server-only";
import { NextResponse } from "next/server";

// Settings 07: dedicated request limiting for the External API (not the login lockout, which would lock a whole venue's operators out).
// A fixed one-minute window held IN THIS SERVER INSTANCE'S MEMORY. That is honest backpressure for one process, NOT a distributed quota:
// with several instances each keeps its own counter, so the real ceiling is (limit x instances). No throughput or capacity claim is made.
// Configuration (documented in docs/EXTERNAL_API.md): EXTERNAL_API_RATE_LIMIT_PER_MINUTE (per credential, default 120) and
// EXTERNAL_API_FAILURE_LIMIT_PER_MINUTE (rejected requests per caller address and event, default 30).
export const WINDOW_MS = 60_000;
const num = (v: string | undefined, d: number) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : d; };
export const limits = () => ({ perCredential: num(process.env.EXTERNAL_API_RATE_LIMIT_PER_MINUTE, 120), failures: num(process.env.EXTERNAL_API_FAILURE_LIMIT_PER_MINUTE, 30) });

type Bucket = { start: number; count: number };
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;

function take(key: string, limit: number, now: number, cost = 1): { ok: boolean; retryAfter: number; remaining: number } {
  let b = buckets.get(key);
  if (!b || now - b.start >= WINDOW_MS) {
    if (buckets.size >= MAX_BUCKETS) for (const [k, v] of buckets) if (now - v.start >= WINDOW_MS) buckets.delete(k);
    if (buckets.size >= MAX_BUCKETS) buckets.clear(); // bounded memory: under a flood the counters restart rather than grow without limit
    b = { start: now, count: 0 };
    buckets.set(key, b);
  }
  if (b.count + cost > limit) return { ok: false, retryAfter: Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000)), remaining: 0 };
  b.count += cost;
  return { ok: true, retryAfter: 0, remaining: limit - b.count };
}
/** Peek without counting: is this bucket already exhausted? */
function exhausted(key: string, limit: number, now: number): number {
  const b = buckets.get(key);
  if (!b || now - b.start >= WINDOW_MS || b.count < limit) return 0;
  return Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000));
}

export function callerAddress(request: Request): string {
  const f = request.headers.get("x-forwarded-for");
  const first = f ? f.split(",")[0].trim().slice(0, 64) : "";
  return first || "unknown";
}

export function tooMany(retryAfter: number, limit: number): NextResponse {
  return NextResponse.json({ ok: false, error: "Too many requests. Wait and try again.", code: "rate_limited", retryAfterSeconds: retryAfter }, {
    status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store", "RateLimit-Limit": String(limit), "RateLimit-Remaining": "0", "RateLimit-Reset": String(retryAfter) },
  });
}

/** Before authentication: refuse the lookup when this caller has already sent too many rejected requests for this event in the window. */
export function checkFailures(request: Request, eventId: string, now = Date.now()): NextResponse | null {
  const l = limits().failures; const w = exhausted(`f|${eventId}|${callerAddress(request)}`, l, now);
  return w ? tooMany(w, l) : null;
}
export function noteFailure(request: Request, eventId: string, now = Date.now()): void { take(`f|${eventId}|${callerAddress(request)}`, limits().failures, now); }
/** After authentication: one counter per credential, so another device of the same venue is never affected. Returns headers to add on success. */
export function checkCredential(credentialId: string, now = Date.now()): { response: NextResponse | null; headers: Record<string, string> } {
  const l = limits().perCredential; const t = take(`c|${credentialId}`, l, now);
  if (!t.ok) return { response: tooMany(t.retryAfter, l), headers: {} };
  return { response: null, headers: { "RateLimit-Limit": String(l), "RateLimit-Remaining": String(t.remaining) } };
}
export function resetRateLimitsForTests(): void { buckets.clear(); }
