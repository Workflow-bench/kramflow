import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { loadReadiness } from "@/lib/server/readiness-store";
import { can } from "@/lib/domain/capabilities";
import { planNotify, sendNotify } from "@/lib/server/notify";
import { appendHistory } from "@/lib/server/object-history";

// POST {cueIds, title, body?, priority, confirm?} : tell the people a change reaches (KF-125). Without confirm:true it only PREVIEWS: the departments and people
// affected and what would happen to each message under their own quiet hours. With it, in-app notifications are written. Nothing is emailed, texted or pushed
// from here, and no outcome says anyone read or heard it. Editors only.
const PRIORITIES = ["low", "normal", "urgent"] as const;
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const body = (await request.json().catch(() => null)) as { cueIds?: unknown; title?: unknown; body?: unknown; priority?: unknown; confirm?: unknown } | null;
  if (!body || !Array.isArray(body.cueIds) || body.cueIds.length === 0 || body.cueIds.length > 80 || body.cueIds.some((c) => typeof c !== "string")) return NextResponse.json({ ok: false, error: "Choose 1 to 80 cues." }, { status: 400 });
  if (typeof body.title !== "string" || body.title.trim().length < 1 || body.title.length > 120) return NextResponse.json({ ok: false, error: "Add a subject of up to 120 characters." }, { status: 400 });
  if (body.body !== undefined && (typeof body.body !== "string" || body.body.length > 600)) return NextResponse.json({ ok: false, error: "The message is at most 600 characters." }, { status: 400 });
  const priority = PRIORITIES.find((p) => p === body.priority);
  if (!priority) return NextResponse.json({ ok: false, error: "Choose a priority." }, { status: 400 });
  const l = await loadContext(eventId);
  if (l instanceof NextResponse) return l;
  if (!can(l.grants, "plan.edit", { kind: "event", id: l.ctx.eventId })) return NextResponse.json({ ok: false, code: "capability_required", error: "You don't have permission to do that." }, { status: 403 });
  const cueIds = [...new Set(body.cueIds as string[])];
  if (cueIds.some((c) => !l.ctx.cues[c])) return NextResponse.json({ ok: false, error: "One of those cues isn't part of this event." }, { status: 404 });
  const loaded = await loadReadiness(l.client, l.ctx.eventId);
  if (!loaded.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "Show readiness isn't installed on this database, so who a change reaches can't be worked out." }, { status: 501 });
  if (!loaded.ok) return NextResponse.json({ ok: false, error: "Couldn't read who is affected. Nothing was sent." }, { status: 503 });
  const planned = await planNotify(l.client, { eventId: l.ctx.eventId, cueIds, priority, data: loaded.data, cues: l.ctx.cues, sections: l.ctx.sections, nowMs: Date.parse(l.ctx.nowIso) });
  if (!planned.ok) return NextResponse.json({ ok: false, error: "Couldn't read quiet hours. Nothing was sent." }, { status: 503 });
  if (body.confirm !== true) {
    // The requirements this change reaches, with their kind, so the blast-radius preview can say equipment from media from people without a second request.
    const touched = new Set(planned.plan.impact.departments.flatMap((d) => d.requirements.map((r) => r.id)));
    const requirements = loaded.data.requirements.filter((r) => touched.has(r.id) && !r.removedAt).map((r) => ({ id: r.id, title: r.title, kind: r.kind, removedAt: r.removedAt }));
    return NextResponse.json({ ok: true, preview: true, impact: planned.plan.impact, recipients: planned.plan.recipients, requirements });
  }
  const sent = await sendNotify(l.client, { eventId: l.ctx.eventId, plan: planned.plan, title: body.title.trim(), body: typeof body.body === "string" ? body.body.trim() : "", priority, cueIds, userId: l.ctx.userId, userName: l.ctx.actorName });
  await appendHistory(l.client, { eventId: l.ctx.eventId, kind: "record", objectId: l.ctx.eventId, action: "notify", actorId: l.ctx.userId, actorName: l.ctx.actorName, summary: `Notified about ${cueIds.length} cue${cueIds.length === 1 ? "" : "s"}: ${sent.written} in-app, ${planned.plan.recipients.length - sent.written - sent.failed} not delivered in the app` });
  return NextResponse.json({ ok: sent.failed === 0, sent: sent.written, failed: sent.failed, recipients: planned.plan.recipients, error: sent.failed ? `${sent.failed} message${sent.failed === 1 ? "" : "s"} could not be saved. The others were.` : undefined }, { status: sent.failed ? 207 : 200 });
}
