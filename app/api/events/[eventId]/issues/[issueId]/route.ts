import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { compareIssue } from "@/lib/server/plan-issues";

// Inventory KF-116: ?against=previous (default) | current | <another issue id>.
// Read-only.

const STATUS = { disabled: 501, "not-found": 404, "no-changes": 409, conflict: 409, error: 500 } as const;

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string; issueId: string }> }) {
  const { eventId, issueId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const against = new URL(request.url).searchParams.get("against") ?? "previous";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(issueId) || (against !== "previous" && against !== "current" && !UUID.test(against))) {
    return NextResponse.json({ ok: false, error: "That issued version doesn't exist.", code: "not-found" }, { status: 404 });
  }
  const supabase = supabaseAdmin();
  let currentSessions: Awaited<ReturnType<typeof fetchSessions>> = [];
  if (against === "current") {
    try {
      currentSessions = await fetchSessions(supabase, auth.eventId);
    } catch (e) {
      console.error("[plan-issues] read failed", e);
      return NextResponse.json({ ok: false, error: "Couldn't read the plan. Try again." }, { status: 500 });
    }
  }
  const result = await compareIssue(supabase, { eventId: auth.eventId, issueId, against, currentSessions });
  if (!result.ok) return NextResponse.json({ ok: false, error: result.message, code: result.reason }, { status: STATUS[result.reason] });
  return NextResponse.json({ ok: true, comparison: result.value });
}
