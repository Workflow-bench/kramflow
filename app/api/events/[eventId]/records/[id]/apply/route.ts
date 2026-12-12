import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { PROPOSABLE_FIELDS } from "@/lib/domain/ops-records";
import { updateRecord } from "@/lib/server/ops-records";
import { casUpdateProgram } from "@/lib/server/program-write";
import { lockGuard } from "@/lib/server/row-locks";
import { writeResponse } from "@/lib/server/ops-records-http";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";

// POST {version, acceptCurrent?} : an editor ACCEPTS a proposal, which applies it to the cue (KF-123). The cue write is conditional on the cue's current version,
// refused while someone else holds a lock, and refused if the field has changed since the proposal was written unless the editor says they have seen the
// current value (`acceptCurrent:true`). The proposal moves to accepted only after the cue write succeeded; if that second step fails the answer says so.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const b = (await request.json().catch(() => null)) as { version?: unknown; acceptCurrent?: unknown } | null;
  if (!b || typeof b.version !== "number") return NextResponse.json({ ok: false, error: "Send the version you loaded." }, { status: 400 });
  const auth = await requireCapability(eventId, "plan.edit");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const p = await db.from("ops_records").select("*").eq("id", id).eq("event_id", auth.eventId).eq("kind", "proposal").is("removed_at", null).maybeSingle();
  if (p.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
  const rec = p.data as { state: string; version: number; data: Record<string, unknown> } | null;
  if (!rec) return writeResponse({ kind: "not_found" });
  if (rec.version !== b.version) return NextResponse.json({ ok: false, code: "conflict", error: "This proposal changed. Reload and look again." }, { status: 409 });
  if (rec.state !== "open") return NextResponse.json({ ok: false, code: "illegal_move", error: `It is already ${rec.state}.` }, { status: 409 });
  const col = PROPOSABLE_FIELDS[String(rec.data.field)];
  if (!col) return NextResponse.json({ ok: false, error: "That field can't be changed from a proposal." }, { status: 400 });
  const cue = await db.from("programs").select("*").eq("id", String(rec.data.cueId)).eq("event_id", auth.eventId).maybeSingle();
  if (cue.error) return NextResponse.json({ ok: false, error: "Couldn't read the cue. Nothing was changed." }, { status: 500 });
  if (!cue.data) return NextResponse.json({ ok: false, code: "cue_gone", error: "The cue this was about no longer exists." }, { status: 409 });
  const row = cue.data as Record<string, unknown>;
  const now = String(row[col] ?? "");
  if (now !== String(rec.data.was ?? "") && b.acceptCurrent !== true) return NextResponse.json({ ok: false, code: "changed_since", error: "The cue changed since this was proposed.", current: now, proposedAgainst: rec.data.was ?? "" }, { status: 409 });
  const locked = await lockGuard(db, auth.eventId, [String(row.id)], auth.userId);
  if (locked) return locked;
  const w = await casUpdateProgram(db, { id: String(row.id), eventId: auth.eventId, version: row.version as number, patch: { [col]: String(rec.data.proposed) || null } });
  if (w.kind === "stale") return NextResponse.json({ ok: false, code: "conflict", error: "The cue was changed by someone else a moment ago. Look at it again before accepting." }, { status: 409 });
  if (w.kind === "error") return NextResponse.json({ ok: false, error: "Couldn't change the cue. Nothing was changed." }, { status: 500 });
  const name = await getUserDisplayName(db, auth.userId);
  const moved = await updateRecord(db, { eventId: auth.eventId, id, version: rec.version, moveTo: "accepted", reason: `Applied to the cue by ${name}`, userId: auth.userId, viewer: { userId: auth.userId, manager: true }, planEdit: true, via: "command" });
  await logActivityAs(db, auth.eventId, auth.userId, "programUpdate", `Applied a proposal to "${String(row.name)}"`);
  await appendHistory(db, { eventId: auth.eventId, kind: "cue", objectId: String(row.id), action: "proposal-applied", actorId: auth.userId, actorName: name, summary: `Applied a proposed change to ${col}`, before: { [col]: now }, after: { [col]: String(rec.data.proposed) } });
  if (moved.kind !== "ok") return NextResponse.json({ ok: true, applied: true, warning: "The cue was changed, but the proposal could not be marked accepted. Mark it accepted by hand." });
  return NextResponse.json({ ok: true, applied: true, record: moved.record });
}
