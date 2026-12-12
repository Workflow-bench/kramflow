import { NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/server/require-auth";
import { supabaseServer } from "@/lib/supabase/server";

// Sign out EVERYWHERE (Settings 10 / D03): ends every session of the signed-in caller's own account, this one included, with the sign-in service's explicit "global" scope. It accepts no target: the account is the verified caller,
// and the request must name that same account and carry a fresh attempt id, so a request built for another account is refused with nothing changed. There is no "others" or per-session variant.
// The answer is strict and no-store. The attempt id is ONLY echoed: nothing here stores or checks it, so it is a label for matching an answer to its request, NOT a replay fence. The same request sent twice runs the sign-out twice,
// and two requests that overlap while both callers are still verified can both execute. What a global sign-out ends is every session the account has WHEN IT RUNS, including sign-ins made after an earlier request.
const NO_STORE = { "Cache-Control": "no-store" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) { auth.headers.set("Cache-Control", "no-store"); return auth; }
  let body: unknown = null;
  try { body = await request.json(); } catch { /* handled below */ }
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!b || b.confirm !== "sign-out-everywhere" || typeof b.attemptId !== "string" || !UUID.test(b.attemptId) || typeof b.accountId !== "string") return NextResponse.json({ ok: false, error: "That request wasn't recognised. Nothing was changed." }, { status: 400, headers: NO_STORE });
  if (b.accountId !== auth.user.id) return NextResponse.json({ ok: false, error: "That request was for a different account. Nothing was changed." }, { status: 409, headers: NO_STORE });
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signOut({ scope: "global" });
  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Couldn't confirm that every session was ended." }, { status: 500, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, scope: "global", accountId: auth.user.id, attemptId: b.attemptId }, { headers: NO_STORE });
}
