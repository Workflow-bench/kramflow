import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { buildIcs, type CallEntry } from "@/lib/integrations/ics";
import { getEventZone } from "@/lib/server/event-zone";

// GET : the signed-in person's OWN calls as an .ics file (KF-307). Only assignments linked to their account; never anyone else's, never contact details. Downloading
// it hands over the times; it says nothing about acceptance, which stays their answer in the app. Removed or declined calls are included as CANCELLED so a calendar that
// already has them drops them.
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const l = await loadContext((await params).eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  const rd = await loadReadiness(l.client, l.ctx.eventId);
  if (!rd.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "Calls aren't enabled on this database yet." }, { status: 501 });
  if (!rd.ok) return NextResponse.json({ ok: false, error: "Couldn't read your calls. No calendar file was made." }, { status: 503 });
  const mine = new Set(rd.data.people.filter((p) => p.userId === l.ctx.userId && !p.removedAt).map((p) => p.id));
  const reqById = new Map(rd.data.requirements.map((r) => [r.id, r]));
  const zone = await getEventZone(l.client, l.ctx.eventId);
  const calls: CallEntry[] = rd.data.assignments.filter((a) => a.personId && mine.has(a.personId) && a.callTime).map((a) => ({ assignmentId: a.id, eventId: l.ctx.eventId, title: `${reqById.get(a.requirementId)?.title ?? "Call"}: call`, startIso: a.callTime as string, endIso: a.releaseTime, location: a.callLocation, callVersion: a.callVersion, cancelled: !!a.removedAt || a.response === "declined", eventZone: zone, role: reqById.get(a.requirementId)?.title }));
  if (calls.length === 0) return NextResponse.json({ ok: false, error: "You have no calls with a time yet." }, { status: 404 });
  return new NextResponse(buildIcs(calls, { nowIso: new Date().toISOString(), calendarName: "KramFlow calls" }), { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="kramflow-calls.ics"', "Cache-Control": "no-store" } });
}
