import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { meBody } from "@/lib/server/readiness-snapshot";
import { callState } from "@/lib/domain/requirements";
import { describeCallChange, toCallFields } from "@/lib/domain/call-change";

// The signed-in member's own calls and appearances (KF-193, KF-195) and the essentials they may see (KF-194). A member linked to no
// person gets essentials and nothing else. Nothing about anyone else is in the answer, and no contact details are.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const l = await loadContext(eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  const loaded = await loadReadiness(l.client, l.ctx.eventId);
  if (!loaded.enabled) return NextResponse.json({ ok: true, enabled: false, note: "Show readiness isn't installed on this database." }, { headers: NO_STORE });
  if (!loaded.ok) return NextResponse.json({ ok: false, error: "Couldn't read your calls." }, { status: 503, headers: NO_STORE });
  const body = meBody(loaded.data, l.ctx);
  // KF-197: for each call that changed since the person last acknowledged, say what it was and what it is now. Without the history table there is no old value
  // to show, and the generic "the call changed" line stays; nothing is invented.
  const callChanges: Record<string, { sentence: string; reackRequired: boolean; changes: string[] }> = {};
  const pending = body.assignments.filter((a) => ["reack-needed", "needs-reissue"].includes(callState(a)));
  if (pending.length > 0) {
    const h = await l.client.from("object_history").select("object_id, before, at").eq("event_id", l.ctx.eventId).eq("object_kind", "assignment").eq("action", "call-change").in("object_id", pending.map((a) => a.id)).order("at", { ascending: true });
    if (!h.error) {
      for (const a of pending) {
        // The oldest change after the version they acknowledged holds the call as they last knew it.
        const entries = ((h.data ?? []) as { object_id: string; before: { callVersion?: number } & Record<string, unknown> }[]).filter((x) => x.object_id === a.id && (x.before?.callVersion ?? 0) >= (a.acknowledgedVersion ?? 0));
        const first = entries[0];
        const c = first ? describeCallChange(toCallFields(first.before), { callTime: a.callTime, callLocation: a.callLocation, releaseTime: a.releaseTime }) : null;
        if (c) callChanges[a.id] = c;
      }
    }
  }
  return NextResponse.json({ ...body, callChanges }, { headers: NO_STORE });
}
