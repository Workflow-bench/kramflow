import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listIssues } from "@/lib/server/plan-issues";
import { freshnessEnabled, readFreshnessToken } from "@/lib/server/freshness-token";

// GET : the public answer behind a printed QR (KF-367). The signed token is the whole authorization: it names one event and one issued version. The answer is only
// current / newer / unknown with the latest version number; it carries no cue, person, contact or note, and is never cached.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  if (!freshnessEnabled()) return NextResponse.json({ ok: false, error: "Freshness check isn't set up." }, { status: 404, headers });
  const claim = readFreshnessToken((await params).token);
  if (!claim) return NextResponse.json({ ok: false, error: "This code isn't valid." }, { status: 404, headers });
  const issues = await listIssues(supabaseAdmin(), claim.eventId);
  if (!issues.ok) return NextResponse.json({ ok: true, state: "unknown", text: "Can't check right now. Ask the production office before relying on this paper.", issue: claim.issue }, { headers });
  const latest = Math.max(0, ...issues.value.map((i) => i.versionNumber));
  const state = latest === 0 ? "unknown" : latest > claim.issue ? "newer" : latest === claim.issue ? "current" : "unknown";
  const text = state === "current" ? `This is version ${claim.issue}, the latest issued.` : state === "newer" ? `Version ${latest} has been issued since this paper (version ${claim.issue}). Get the new one.` : "This paper's version can't be matched to an issued version. Ask the production office.";
  return NextResponse.json({ ok: true, state, text, issue: claim.issue, latest: latest || null }, { headers });
}
