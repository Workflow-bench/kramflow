import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listHistory, type ObjectKind } from "@/lib/server/object-history";

const KINDS = new Set<string>(["cue", "section", "show", "requirement", "assignment", "issue", "proposal", "task", "record"]);
// GET ?kind=&objectId=&limit= : attributed history, newest first. Members only. Contact values never appear here (summaries are written without them).
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const u = new URL(request.url).searchParams;
  const kind = u.get("kind");
  const r = await listHistory(supabaseAdmin(), auth.eventId, { kind: kind && KINDS.has(kind) ? (kind as ObjectKind) : undefined, objectId: u.get("objectId") ?? undefined, limit: Number(u.get("limit")) || 50 });
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, entries: [] });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read history." }, { status: 503 });
  return NextResponse.json({ ok: true, enabled: true, entries: r.entries });
}
