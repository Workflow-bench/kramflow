import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { redeemCode } from "@/lib/server/control-state";
import { getClientIp, refundAttempt, reserveAttempt, type RateLimitPolicy } from "@/lib/server/rate-limit";

// POST { code } : a local adapter exchanges a one-time pairing code (KF-320). INTENTIONALLY PUBLIC (listed with its reason in route-security.test.ts): the adapter has no session. Its
// only authorization is possession of a six-digit code that was shown once to a person holding integrations.manage, works once, expires in ten minutes and is stored only as a hash.
// NO credential, token, device binding or live effect is produced: no local adapter exists and external control is OFF, so a successful redemption only proves the pairing and consumes
// the code.
//
// Contract, chosen on purpose:
//   - Attempts are RESERVED atomically before any lookup (same shape as /api/tv/connect: 5 tries, then 1 minute doubling to 30 minutes). A valid code hands its attempt back; a wrong one never does.
//   - 429  locked out (Retry-After given).
//   - 503  also when the attempt could not be counted: the lockout is the only thing between a guesser and a six-digit code, so nothing is looked up without it.
//   - 400  the body is not JSON or the code is not six digits.
//   - 404  wrong, expired, already used, or pairing not installed on this database. These four are deliberately indistinguishable.
//   - 503  the pairing store could not be read. It says nothing about any code, so it leaks nothing, and the caller must not assume the code was consumed.
const BUCKET = "control-pair";
const POLICY: RateLimitPolicy = { threshold: 5, baseLockoutMs: 60_000, maxLockoutMs: 30 * 60_000 };
const DECAY_MS = 15 * 60_000;
const NO_STORE = { "Cache-Control": "no-store" };
const INVALID = "Invalid or expired code.";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const reservation = await reserveAttempt(BUCKET, ip, POLICY, DECAY_MS);
  if (!reservation.allowed) return NextResponse.json({ ok: false, error: "Too many attempts. Wait a moment and try again.", retryAfterSeconds: reservation.retryAfterSeconds }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(reservation.retryAfterSeconds) } });
  if (reservation.unavailable) return NextResponse.json({ ok: false, error: "Couldn't check the code. Try again." }, { status: 503, headers: NO_STORE });
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) return NextResponse.json({ ok: false, error: INVALID }, { status: 400, headers: NO_STORE });
  const r = await redeemCode(supabaseAdmin(), code);
  if (!r.enabled) return NextResponse.json({ ok: false, error: INVALID }, { status: 404, headers: NO_STORE });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't check the code. Try again." }, { status: 503, headers: NO_STORE });
  if (!r.value) return NextResponse.json({ ok: false, error: INVALID }, { status: 404, headers: NO_STORE });
  await refundAttempt(BUCKET, ip);
  return NextResponse.json({ ok: true, label: r.value.label, credentialIssued: false }, { headers: NO_STORE });
}
