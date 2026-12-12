import { NextResponse } from "next/server";
import { authorizeLiveCommand } from "@/lib/server/live-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { COMMAND_ID, readReceipt, receiptsEnabled } from "@/lib/server/live-command-receipts";

// Read-only reconciliation of ONE live command by its identity: was this command id applied?
// Only the actor that sent it can see it. It never resends anything. "unavailable" is returned when
// receipts are not switched on; the caller must then treat an unknown outcome as unknown.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ commandId: string }> }) {
  const { commandId } = await params;
  const eventId = new URL(request.url).searchParams.get("eventId");
  // Reading back one command's receipt is part of calling the show: the capability of the plainest command (KF-133).
  const auth = await authorizeLiveCommand(eventId, "next", async () => {
    const { data } = await supabaseAdmin().from("live_state").select("active_session_id").eq("event_id", eventId as string).single();
    return (data as { active_session_id: string | null } | null)?.active_session_id ?? null;
  });
  if (auth instanceof NextResponse) return auth;
  if (!COMMAND_ID.test(commandId)) return NextResponse.json({ ok: false, error: "Not a command id." }, { status: 400, headers: NO_STORE });
  if (!receiptsEnabled()) return NextResponse.json({ ok: true, status: "unavailable", reason: "receipts_off" }, { headers: NO_STORE });
  const found = await readReceipt(supabaseAdmin(), auth.eventId, commandId.toLowerCase());
  if (found.kind === "unavailable") return NextResponse.json({ ok: true, status: "unavailable", reason: "not_installed" }, { headers: NO_STORE });
  if (found.kind === "error") return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500, headers: NO_STORE });
  // A command somebody else sent is not this caller's to see: indistinguishable from "not recorded".
  if (found.kind === "none" || found.receipt.actor !== auth.userId) return NextResponse.json({ ok: true, status: "not_recorded" }, { headers: NO_STORE });
  const r = found.receipt;
  return NextResponse.json({ ok: true, status: "applied", action: r.action, appliedVersion: r.appliedVersion, at: r.at }, { headers: NO_STORE });
}
