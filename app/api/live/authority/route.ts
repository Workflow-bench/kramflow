import { NextResponse } from "next/server";
import { authorizeLiveObserver } from "@/lib/server/live-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { receiptsEnabled } from "@/lib/server/live-command-receipts";
import { holderFromLog, pendingRequest } from "@/lib/control-authority";

// Read-only: who holds the show lease right now, by the SERVER's clock. The browser draws its own
// age from the live row and its own clock; this answer is what it uses to correct a skewed clock and
// to learn the holder's name (only a claim record that names the holder's exact device counts).
// Nothing here changes any state.
const NO_STORE = { "Cache-Control": "no-store" };
const CLAIM_ACTIONS = ["claimControl", "handoffControl", "requestControl", "releaseControl"];

export async function GET(request: Request) {
  const eventId = new URL(request.url).searchParams.get("eventId");
  const auth = await authorizeLiveObserver(eventId); // read-only: observers may see who holds the show (KF-144)
  if (auth instanceof NextResponse) return auth;
  const supabase = supabaseAdmin();
  const { data: row, error } = await supabase
    .from("live_state")
    .select("controller_id, controller_claimed_at, version")
    .eq("event_id", auth.eventId)
    .single();
  if (error || !row) return NextResponse.json({ ok: false, error: "Couldn't read the live state." }, { status: 500, headers: NO_STORE });
  const { data: log, error: logError } = await supabase
    .from("activity_log")
    .select("action, detail, actor_name, created_at")
    .eq("event_id", auth.eventId)
    .in("action", CLAIM_ACTIONS)
    .order("created_at", { ascending: false })
    .limit(30);
  const rows = logError ? null : ((log ?? []) as { action: string; detail: string | null; actor_name: string | null; created_at: string }[]);
  const now = Date.now();
  return NextResponse.json(
    {
      ok: true,
      serverNow: new Date(now).toISOString(),
      controllerId: row.controller_id ?? null,
      claimedAt: row.controller_claimed_at ?? null,
      version: row.version,
      // null (not "nobody") when the claim log could not be read: unknown stays unknown.
      holder: rows ? holderFromLog(rows, row.controller_id ?? null) : null,
      request: rows ? pendingRequest(rows, now) : null,
      capabilities: { receipts: receiptsEnabled() },
    },
    { headers: NO_STORE }
  );
}
