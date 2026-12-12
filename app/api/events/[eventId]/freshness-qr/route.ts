import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listIssues } from "@/lib/server/plan-issues";
import { freshnessEnabled, makeFreshnessToken } from "@/lib/server/freshness-token";

// GET ?pack=cue-sheet|call-sheet|emergency : what a printed page needs to carry its freshness QR (KF-367). Members who can read the plan only. The version in the code is the REAL latest
// issued version read now; nothing is invented. States: disabled (no signing secret on this deployment: no code is printed), no_issue (nothing has been issued, so there is nothing to
// compare a paper against), unavailable (the issues could not be read), ready. The token is generated on the server and only ever names the event, the issued version and the pack.
const PACKS = ["cue-sheet", "call-sheet", "emergency"] as const;
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  const auth = await requireCapability((await params).eventId, "plan.read");
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  const pack = PACKS.find((p) => p === url.searchParams.get("pack"));
  if (!pack) return NextResponse.json({ ok: false, error: "Unknown pack." }, { status: 400, headers });
  if (!freshnessEnabled()) return NextResponse.json({ ok: true, state: "disabled" }, { headers });
  const issues = await listIssues(supabaseAdmin(), auth.eventId);
  if (!issues.ok) return NextResponse.json({ ok: true, state: issues.reason === "disabled" ? "no_issue" : "unavailable" }, { headers });
  const latest = Math.max(0, ...issues.value.map((i) => i.versionNumber));
  if (latest === 0) return NextResponse.json({ ok: true, state: "no_issue" }, { headers });
  // A pack made from one specific issued version (the emergency pack) names THAT version; anything else names the latest. A version that was never issued is refused, not invented.
  const asked = url.searchParams.get("issue");
  let issue = latest;
  if (asked !== null && asked !== "") {
    const n = Number(asked);
    if (!Number.isInteger(n) || !issues.value.some((i) => i.versionNumber === n)) return NextResponse.json({ ok: false, error: "That version was never issued." }, { status: 400, headers });
    issue = n;
  }
  const token = makeFreshnessToken({ eventId: auth.eventId, issue, pack });
  if (!token) return NextResponse.json({ ok: true, state: "unavailable" }, { headers });
  return NextResponse.json({ ok: true, state: "ready", issue, latest, url: `${url.origin}/api/freshness/${token}`, generatedAt: new Date().toISOString() }, { headers });
}
