import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { applyContactDelivery } from "@/lib/data/sessions";
import { lineageAvailable, recordLineage } from "@/lib/server/lineage";
import { copyCueInto } from "@/lib/server/copy-cue";
import { copyEffect, validateCopyRequest, type CopySource } from "@/lib/domain/copy-plan";
import { createSection } from "@/lib/server/partitions";
import { lockGuard } from "@/lib/server/row-locks";

// POST {sourceIds, targetSessionId, targetPartitionId?, sourceSectionId?, confirm?} : copy cues (or a whole section) into any show of THIS event (KF-060/061).
// Without `confirm:true` nothing is written: the answer is the exact effect to approve. Every copy has a NEW id and a lineage row; copies are appended at the end
// of the target. A section copy creates one new section and copies its cues into it, in order. It is not one database transaction: if any copy fails, the copies
// already made in this request are removed again and the answer says nothing was copied (or, if even that cleanup failed, exactly which copies remain).
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  const db = supabaseAdmin();
  const sectionId = typeof body.sourceSectionId === "string" ? body.sourceSectionId : null;

  let srcIds: string[];
  if (sectionId) {
    const members = await db.from("programs").select("id, sort_order").eq("event_id", auth.eventId).eq("partition_id", sectionId).order("sort_order", { ascending: true });
    if (members.error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    srcIds = ((members.data ?? []) as { id: string }[]).map((m) => m.id);
    if (srcIds.length === 0) return NextResponse.json({ ok: false, error: "That section has no cues to copy." }, { status: 400 });
  } else {
    const v = validateCopyRequest(body);
    if (!v.ok) return NextResponse.json({ ok: false, error: v.error }, { status: 400 });
    srcIds = v.ids;
  }
  if (typeof body.targetSessionId !== "string" || !body.targetSessionId) return NextResponse.json({ ok: false, error: "Choose which show to copy into." }, { status: 400 });
  const target = await db.from("sessions").select("id, day_label, session_label").eq("id", body.targetSessionId).eq("event_id", auth.eventId).maybeSingle();
  if (target.error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!target.data) return NextResponse.json({ ok: false, error: "That show isn't part of this event." }, { status: 404 });
  const targetLabel = `${(target.data as { day_label: string }).day_label} ${(target.data as { session_label: string }).session_label}`.trim();

  const srcs = await db.from("programs").select("*").eq("event_id", auth.eventId).in("id", srcIds);
  if (srcs.error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  const byId = new Map(((srcs.data ?? []) as Record<string, unknown>[]).map((r) => [r.id as string, r]));
  if (srcIds.some((id) => !byId.has(id))) return NextResponse.json({ ok: false, error: "One of those cues isn't part of this event." }, { status: 404 });
  const ordered = srcIds.map((id) => byId.get(id)!);

  const effect = copyEffect(ordered as unknown as CopySource[], targetLabel);
  if (body.confirm !== true) return NextResponse.json({ ok: true, preview: true, effect, targetLabel });

  if (!(await lineageAvailable(db))) return NextResponse.json({ ok: false, code: "disabled", error: "Copying isn't switched on for this database yet. Nothing was copied." }, { status: 501 });
  // Copying reads the source only, but a section copy of a cue someone locked would still duplicate their in-progress state: say so rather than copy it silently.
  const locked = await lockGuard(db, auth.eventId, srcIds, auth.userId);
  if (locked) return locked;
  await applyContactDelivery(db, auth.eventId, ordered as unknown as { id: string; presenter_contact: string | null }[], "include");

  const madeIds: string[] = [];
  let newSectionId: string | null = null;
  const undo = async (): Promise<string[]> => {
    const left: string[] = [];
    for (const id of madeIds) {
      const d = await db.from("programs").delete().eq("id", id).eq("event_id", auth.eventId);
      if (d.error) left.push(id);
    }
    if (newSectionId) await db.from("partitions").delete().eq("id", newSectionId).eq("event_id", auth.eventId);
    return left;
  };
  let partitionId: string | null = typeof body.targetPartitionId === "string" ? body.targetPartitionId : null;
  if (partitionId) {
    const own = await db.from("partitions").select("id, session_id").eq("id", partitionId).eq("event_id", auth.eventId).maybeSingle();
    if (own.error || !own.data || (own.data as { session_id: string }).session_id !== body.targetSessionId) return NextResponse.json({ ok: false, error: "That section isn't in the show you chose." }, { status: 404 });
  }
  if (sectionId) {
    const sec = await db.from("partitions").select("id, label").eq("id", sectionId).eq("event_id", auth.eventId).maybeSingle();
    if (sec.error || !sec.data) return NextResponse.json({ ok: false, error: "That section isn't part of this event." }, { status: 404 });
    newSectionId = crypto.randomUUID();
    const made = await createSection(db, { eventId: auth.eventId, sessionId: body.targetSessionId, id: newSectionId, label: `${(sec.data as { label: string }).label} (copy)`.slice(0, 120), startTime: null, allowDuplicateName: true });
    if (!made.ok) { newSectionId = null; return NextResponse.json({ ok: false, error: "Couldn't create the copied section. Nothing was copied." }, { status: 500 }); }
    partitionId = newSectionId;
    const lin = await recordLineage(db, { eventId: auth.eventId, kind: "section", id: newSectionId, sourceId: sectionId, userId: auth.userId });
    if (!lin.ok) { await undo(); return NextResponse.json({ ok: false, error: "Couldn't record where the section came from. Nothing was copied." }, { status: 500 }); }
  }
  for (const src of ordered) {
    const r = await copyCueInto(db, { eventId: auth.eventId, userId: auth.userId, src, sessionId: body.targetSessionId, partitionId, nameSuffix: " (copy)" });
    if (!r.ok) {
      const left = await undo();
      return NextResponse.json({ ok: false, error: left.length ? `Copying stopped and ${left.length} copied cue${left.length === 1 ? "" : "s"} could not be removed. Check the end of ${targetLabel}.` : "Copying stopped. The copies made so far were removed; nothing was copied.", remaining: left }, { status: 500 });
    }
    madeIds.push(r.id);
  }
  await logActivityAs(db, auth.eventId, auth.userId, "programCopy", `Copied ${madeIds.length} cue${madeIds.length === 1 ? "" : "s"} to ${targetLabel}`);
  return NextResponse.json({ ok: true, created: madeIds, sectionId: newSectionId, effect, targetLabel }, { status: 201 });
}
