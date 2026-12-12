import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { listIssues, planBasis } from "@/lib/server/plan-issues";
import { buildExport, EXPORT_PACKS, type ExportPack } from "@/lib/export/cue-export";

// GET ?issue=<n | draft>&fingerprint=<hex>&pack=&sessionId= : is the file I hold still current? (KF-093) Answers from the file's own printed facts: the issued version it
// came from (or "draft"), and optionally its content fingerprint, compared with what the same export would contain right now. Read only.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const u = new URL(request.url).searchParams;
  const issueRaw = u.get("issue") ?? "";
  const fp = (u.get("fingerprint") ?? "").trim().toLowerCase();
  if (fp && !/^[0-9a-f]{8,64}$/.test(fp)) return NextResponse.json({ ok: false, error: "A fingerprint is 8 to 64 letters a-f and digits." }, { status: 400 });
  const pack = (u.get("pack") ?? "full") as ExportPack;
  if (!EXPORT_PACKS.includes(pack)) return NextResponse.json({ ok: false, error: "Unknown pack." }, { status: 400 });
  const draft = issueRaw === "draft";
  const asked = draft ? null : Number(issueRaw);
  if (!draft && (!Number.isInteger(asked) || (asked as number) < 1)) return NextResponse.json({ ok: false, error: "Say which issued version the file came from (a number), or draft." }, { status: 400 });
  const db = supabaseAdmin();
  const issues = await listIssues(db, auth.eventId);
  if (!issues.ok) return NextResponse.json({ ok: true, answer: "unknown", text: "Issued versions can't be read here, so whether this file is current can't be checked." });
  const latest = [...issues.value].sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null;
  let sessions;
  try { sessions = await fetchSessions(db, auth.eventId, { contacts: auth.role === "viewer" ? "omit" : "include" }); } catch { return NextResponse.json({ ok: false, error: "Couldn't read the plan to compare with." }, { status: 503 }); }
  const basis = await planBasis(db, auth.eventId, sessions);
  const planChanged = basis.status === "changed";
  let fingerprintMatches: boolean | null = null;
  if (fp) {
    const ev = await db.from("events").select("id, name, venue, timezone, event_date").eq("id", auth.eventId).maybeSingle();
    if (!ev.data) return NextResponse.json({ ok: false, error: "Couldn't read the event." }, { status: 503 });
    const e = ev.data as { id: string; name: string; venue: string | null; timezone: string | null; event_date: string | null };
    const built = buildExport({ event: { id: e.id, name: e.name, venue: e.venue, timezone: e.timezone, eventDate: e.event_date }, sessions, actor: { role: auth.role, name: "check" }, generatedAt: new Date().toISOString(), request: { format: "json", pack, sessionId: u.get("sessionId") } });
    fingerprintMatches = "error" in built ? null : built.provenance.contentFingerprint.startsWith(fp);
  }
  let answer: "current" | "newer-issue" | "draft-changed" | "no-issue" | "unknown";
  let text: string;
  if (draft) { answer = fingerprintMatches === true ? "current" : fingerprintMatches === false ? "draft-changed" : "unknown"; text = fingerprintMatches === true ? "This draft is identical to the plan as it is now." : fingerprintMatches === false ? "The plan has changed since this draft file was made." : "A draft can only be checked with its fingerprint."; }
  else if (!latest) { answer = "no-issue"; text = "No version has been issued, so a file said to come from an issued version cannot be matched."; }
  else if (latest.versionNumber > (asked as number)) { answer = "newer-issue"; text = `Version ${latest.versionNumber} has been issued since version ${asked}. This file is out of date.`; }
  else if (latest.versionNumber === asked) { answer = planChanged ? "draft-changed" : "current"; text = planChanged ? `Version ${asked} is the latest issued, but the plan has been edited since. The file matches the issue, not today's draft.` : `Version ${asked} is the latest issued and the plan still matches it.`; }
  else { answer = "unknown"; text = `Version ${asked} hasn't been issued here.`; }
  return NextResponse.json({ ok: true, answer, text, latestIssued: latest?.versionNumber ?? null, fingerprintMatches });
}
