import { NextResponse } from "next/server";
import { NO_STORE, requireIntegrationCredential } from "@/lib/server/integration-credentials";
import { readExternalState } from "@/lib/server/external-state";
import { supabaseAdmin } from "@/lib/supabase/server";

// GET /api/v1/events/{eventId}/state  (scope state:read). READ-ONLY: it changes no live state, lease, cue, display, receipt or broadcast.
// Authenticate first, then compose the minimal allowlisted payload (lib/external-api/state.ts). Private: never cached.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const credential = await requireIntegrationCredential(request, eventId, "state:read");
  if (credential instanceof NextResponse) return credential;
  const read = await readExternalState(supabaseAdmin(), eventId);
  const headers = { ...NO_STORE, ...credential.rateHeaders };
  if (read.kind === "missing") return NextResponse.json({ ok: false, error: "This event has no live state yet.", code: "live_state_missing" }, { status: 404, headers });
  if (read.kind === "unavailable") return NextResponse.json({ ok: false, error: "The show state could not be read right now. Try again.", code: "state_unavailable", part: read.part }, { status: 503, headers });
  return NextResponse.json(read.state, { headers });
}
