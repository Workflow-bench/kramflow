import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { can } from "@/lib/domain/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { KINDS, isKind } from "@/lib/domain/ops-records";
import { removeRecord, updateRecord } from "@/lib/server/ops-records";
import { writeResponse } from "@/lib/server/ops-records-http";
import { appendHistory } from "@/lib/server/object-history";
import { moveGuard } from "@/lib/server/ops-rules";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// PATCH {version, data?, moveTo?, reason?} : edit fields and/or move to another state in one conditional write.
// DELETE ?version= : soft remove. Both need the record's own kind capability; a record the person cannot see answers 404.
async function kindOf(eventId: string, id: string) {
  const { data } = await supabaseAdmin().from("ops_records").select("kind").eq("id", id).eq("event_id", eventId).maybeSingle();
  return data && isKind((data as { kind: unknown }).kind) ? ((data as { kind: keyof typeof KINDS }).kind) : null;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const body = (await request.json().catch(() => null)) as { version?: unknown; data?: unknown; moveTo?: unknown; reason?: unknown } | null;
  if (!body || typeof body.version !== "number") return NextResponse.json({ ok: false, error: "Send the version you loaded." }, { status: 400 });
  if (body.moveTo !== undefined && typeof body.moveTo !== "string") return NextResponse.json({ ok: false, error: "moveTo must be text." }, { status: 400 });
  // Authenticate and confirm event membership BEFORE any lookup of a private record; the kind's own write capability is checked once the kind is known (R1 F2).
  const member = await requireCapability(eventId, "plan.read");
  if (member instanceof NextResponse) return member;
  const kind = await kindOf(eventId, id);
  if (!kind) return writeResponse({ kind: "not_found" });
  const auth = await requireCapability(eventId, KINDS[kind].write);
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const manager = can(auth.grants, "requirements.manage", { kind: "event", id: auth.eventId });
  const planEdit = can(auth.grants, "plan.edit", { kind: "event", id: auth.eventId });
  const r = await updateRecord(db, { eventId: auth.eventId, id, version: body.version, data: body.data, moveTo: body.moveTo as string | undefined, reason: typeof body.reason === "string" ? body.reason : undefined, userId: auth.userId, viewer: { userId: auth.userId, manager }, planEdit, guard: typeof body.moveTo === "string" ? moveGuard(db, auth.eventId, body.moveTo, Date.now(), auth.userId) : undefined });
  if (r.kind === "ok") {
    const name = await getUserDisplayName(db, auth.userId);
    await appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: id, action: body.moveTo ? `${kind}.${body.moveTo}` : r.invalidatedTo ? `${kind}.edit_invalidated` : `${kind}.edit`, actorId: auth.userId, actorName: name, reason: typeof body.reason === "string" ? body.reason : null, summary: body.moveTo ? `${KINDS[kind].label} moved to ${body.moveTo}` : r.invalidatedTo ? `Edited ${KINDS[kind].label.toLowerCase()}; it was approved, so it went back to ${r.invalidatedTo} and needs approving again` : `Edited ${KINDS[kind].label.toLowerCase()}` });
  }
  // A newer technical document version going live retires the one it replaces (KF-233); if that second step fails the answer says so.
  if (r.kind === "ok" && kind === "tech_doc" && body.moveTo === "approved" && typeof r.record.data.supersedes === "string") {
    const old = await db.from("ops_records").select("version, state").eq("id", r.record.data.supersedes).eq("event_id", auth.eventId).maybeSingle();
    const o = old.data as { version: number; state: string } | null;
    if (o && o.state === "approved") {
      const m = await updateRecord(db, { eventId: auth.eventId, id: r.record.data.supersedes, version: o.version, moveTo: "superseded", reason: `Replaced by version ${String(r.record.data.version)}`, userId: auth.userId, viewer: { userId: auth.userId, manager } });
      if (m.kind !== "ok") return NextResponse.json({ ok: true, record: r.record, warning: "The new version is approved, but the one it replaces could not be marked replaced. Do that by hand so nobody works from it." });
    }
  }
  return writeResponse(r);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const version = Number(new URL(request.url).searchParams.get("version"));
  if (!Number.isInteger(version)) return NextResponse.json({ ok: false, error: "Send the version you loaded." }, { status: 400 });
  const member = await requireCapability(eventId, "plan.read");
  if (member instanceof NextResponse) return member;
  const kind = await kindOf(eventId, id);
  if (!kind) return writeResponse({ kind: "not_found" });
  const auth = await requireCapability(eventId, KINDS[kind].write);
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const manager = can(auth.grants, "requirements.manage", { kind: "event", id: auth.eventId });
  const planEdit = can(auth.grants, "plan.edit", { kind: "event", id: auth.eventId });
  const r = await removeRecord(db, { eventId: auth.eventId, id, version, userId: auth.userId, viewer: { userId: auth.userId, manager }, planEdit });
  if (r.kind === "ok") await appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: id, action: `${kind}.remove`, actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: `Removed ${KINDS[kind].label.toLowerCase()}` });
  return writeResponse(r);
}
