import { NextResponse } from "next/server";
import { can } from "@/lib/domain/capabilities";
import { loadContext } from "@/lib/server/readiness-context";
import { loadContacts } from "@/lib/server/readiness-store";

// Crew contact details (phone, email). Kept out of the readiness snapshot: only someone who may read contacts gets them here.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const l = await loadContext(eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  if (!can(l.grants, "contacts.read", { kind: "event", id: l.ctx.eventId })) return NextResponse.json({ ok: false, code: "capability_required", capability: "contacts.read", error: "You don't have permission to see contact details." }, { status: 403, headers: NO_STORE });
  const r = await loadContacts(l.client, l.ctx.eventId);
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, contacts: {} }, { headers: NO_STORE });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read contact details." }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled: true, contacts: r.contacts }, { headers: NO_STORE });
}
