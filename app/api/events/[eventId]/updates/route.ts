import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { buildChatPreview, callerOrigin } from "@/lib/integrations/chat-preview-build";

// GET: what a non-critical chat update WOULD look like (KF-308, Settings 09). NO SENDER IS CONNECTED: nothing in this app delivers a Slack, Teams or email message, nothing is queued, sent or stored by this route, and it reads nothing
// beyond the caller's access to THIS event (viewer, editor or owner; outsiders and revoked members are refused by requireEventAccess). The examples are invented text, so no event name, cue, contact or requirement is read or shown.
// The record link is built here from the event id and a registered destination of this event; a caller cannot supply one. The answer is never cached.
const NO_STORE = { "Cache-Control": "no-store" };
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) { auth.headers.set("Cache-Control", "no-store"); return auth; }
  return NextResponse.json(buildChatPreview(auth.eventId, callerOrigin(request), Date.now()), { headers: NO_STORE });
}
