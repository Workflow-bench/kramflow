import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { getRunningRun, runDrift } from "@/lib/server/runs";

// Inventory KF-115: which plan the running show follows, and how the plan has moved since. Read-only; any member.
// Plan content only (the stored plan holds no presenter contacts), so the same answer is safe for every role.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const supabase = supabaseAdmin();
  const { data: live, error } = await supabase.from("live_state").select("active_session_id, progress_by_session").eq("event_id", auth.eventId).single();
  if (error || !live) return NextResponse.json({ ok: false, error: "Couldn't read the live state." }, { status: 500, headers: NO_STORE });
  const requested = new URL(request.url).searchParams.get("showId");
  const showId = requested ?? (live.active_session_id as string | null);
  if (!showId) return NextResponse.json({ ok: true, enabled: true, run: null }, { headers: NO_STORE });
  const found = await getRunningRun(supabase, auth.eventId, showId);
  if (!found.enabled) return NextResponse.json({ ok: true, enabled: false, run: null }, { headers: NO_STORE });
  if (!found.ok) return NextResponse.json({ ok: false, error: found.message }, { status: 500, headers: NO_STORE });
  if (!found.value) return NextResponse.json({ ok: true, enabled: true, run: null }, { headers: NO_STORE });
  const run = found.value;
  try {
    const sessions = await fetchSessions(supabase, auth.eventId);
    const progress = (live.progress_by_session as Record<string, { currentOrder: number | null } | undefined>)[showId];
    const drift = runDrift(run, sessions, { sessionId: showId, currentOrder: progress?.currentOrder ?? null });
    return NextResponse.json(
      {
        ok: true,
        enabled: true,
        run: { id: run.id, kind: run.kind, state: run.state, basis: run.basis, startedAt: run.startedAt },
        drift: { identical: drift.identical, currentHash: drift.currentHash, review: drift.review },
        outputs: { follows: "current-plan", note: "General, AV, Green Room and Presenter screens show the current plan. They are not pinned to the version this run follows." },
      },
      { headers: NO_STORE }
    );
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't compare the plan." }, { status: 500, headers: NO_STORE });
  }
}
