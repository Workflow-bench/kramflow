import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { contactDelivery, stripContacts } from "@/lib/server/data-scope";

// The plan (sessions, sections, cues) for the signed-in member, scoped BY ROLE ON THE SERVER (inventory KF-287).
// The browser used to read the tables directly with its own session, which delivered every column of every row,
// including presenter contacts, to viewers (and to realtime payloads). Now the browser asks here; realtime is only
// a "something changed, ask again" signal (lib/use-sessions.ts), and a viewer's response never contains a contact.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  try {
    const delivery = contactDelivery({ kind: "member", role: auth.role });
    const fetched = await fetchSessions(supabaseAdmin(), auth.eventId, { contacts: delivery });
    // Defence in depth: whatever the fetch returned, a "omit" audience is stripped again before serialising.
    const sessions = delivery === "omit" ? stripContacts(fetched) : fetched;
    return NextResponse.json({ ok: true, role: auth.role, contactsIncluded: delivery === "include", sessions }, { headers: NO_STORE });
  } catch (e) {
    console.error("[plan] read failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500, headers: NO_STORE });
  }
}
