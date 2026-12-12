import { NextResponse } from "next/server";
import { authorizeLiveObserver } from "@/lib/server/live-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { currentRunContext, readRunEvents } from "@/lib/server/run-log";
import { effectiveOccurrences } from "@/lib/plan/execution-log";

// Inventory KF-141: read the execution log (append-only). Anyone who may watch the show may read it; it holds no presenter
// contact. Read-only. A database without the prepared migration answers { enabled: false }: "there is no log here", which is
// not the same thing as "nothing happened".
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await authorizeLiveObserver(eventId);
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  const supabase = supabaseAdmin();
  let runId = url.searchParams.get("runId");
  if (runId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) return NextResponse.json({ ok: false, error: "runId must be a UUID." }, { status: 400 });
  if (!runId && url.searchParams.get("current") === "1") {
    const ctx = await currentRunContext(supabase, auth.eventId);
    if (!ctx.ok) return NextResponse.json({ ok: false, error: "Couldn't tell which run is live." }, { status: 503, headers: NO_STORE });
    runId = ctx.runId;
  }
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "200", 10) || 200, 1), 1000);
  const r = await readRunEvents(supabase, auth.eventId, { runId, limit });
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, note: "The execution log isn't installed on this database. Nothing is being recorded." }, { headers: NO_STORE });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read the log." }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled: true, runId, events: r.events, occurrences: effectiveOccurrences(r.events) }, { headers: NO_STORE });
}
