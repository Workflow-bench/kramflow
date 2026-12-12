import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { lockGuard } from "@/lib/server/row-locks";
import { deleteCuesAtomic, moveCuesAtomic } from "@/lib/server/atomic-ops";
import { appendHistory } from "@/lib/server/object-history";
import { logActivityAs } from "@/lib/server/activity-log";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { deleteEffect, moveEffect, validateGroupRequest, type MoveSource } from "@/lib/domain/move-plan";

// POST {action:"move"|"delete", cueIds | sourceSectionId, targetSessionId (move), targetPartitionId?, versions?, confirm?} (KF-060/061).
// Without confirm:true nothing is written: the answer is the exact effect AND the version of every cue, which the confirm must send back. The write is ONE database call (ops_move_cues /
// ops_delete_cues): every cue is still at its previewed version or nothing changes. If that function is not installed the answer is 501 and nothing is written: single updates with cleanup
// would not be atomic and are not offered. Cues keep their identities, so references to them keep working. A lost or unreadable answer is never retried for you.
type Row = Record<string, unknown>;
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || (body.action !== "move" && body.action !== "delete")) return NextResponse.json({ ok: false, error: "Choose move or delete." }, { status: 400 });
  const v = validateGroupRequest(body);
  if (!v.ok) return NextResponse.json({ ok: false, error: v.error }, { status: 400 });
  const db = supabaseAdmin();

  let ids = v.ids ?? [];
  let sectionLabel: string | null = null;
  if (v.sectionId) {
    const sec = await db.from("partitions").select("id, label, session_id").eq("id", v.sectionId).eq("event_id", auth.eventId).maybeSingle();
    if (sec.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
    if (!sec.data) return NextResponse.json({ ok: false, error: "That section isn't part of this event." }, { status: 404 });
    sectionLabel = String((sec.data as Row).label);
    const members = await db.from("programs").select("id, sort_order").eq("event_id", auth.eventId).eq("partition_id", v.sectionId).order("sort_order", { ascending: true });
    if (members.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
    ids = ((members.data ?? []) as { id: string }[]).map((m) => m.id);
    if (ids.length === 0) return NextResponse.json({ ok: false, error: "That section has no cues." }, { status: 400 });
  }
  const srcs = await db.from("programs").select("id, name, duration, start_time, time_is_computed, partition_id, version, session_id").eq("event_id", auth.eventId).in("id", ids);
  if (srcs.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
  const rows = (srcs.data ?? []) as Row[];
  if (rows.length !== ids.length) return NextResponse.json({ ok: false, error: "One of those cues isn't part of this event." }, { status: 404 });
  const ordered = ids.map((id) => rows.find((r) => r.id === id)!) as unknown as (MoveSource & { session_id: string })[];

  // Where the group sits now, and what hangs on it.
  const showIds = [...new Set(ordered.map((r) => r.session_id))];
  const shows = await db.from("sessions").select("id, day_label, session_label").eq("event_id", auth.eventId).in("id", [...showIds, ...(typeof body.targetSessionId === "string" ? [body.targetSessionId] : [])]);
  if (shows.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
  const label = (id: string) => { const s = ((shows.data ?? []) as Row[]).find((x) => x.id === id); return s ? `${s.day_label} ${s.session_label}`.trim() : "its show"; };
  const reqs = await db.from("requirements").select("id, scope_id").eq("event_id", auth.eventId).eq("scope_level", "cue").in("scope_id", ids).is("removed_at", null);
  const recs = await db.from("ops_records").select("kind, data").eq("event_id", auth.eventId).in("kind", ["timing_rule", "stage_clear", "comment", "task", "rehearsal_note", "script_block"]).is("removed_at", null).limit(1000);
  if (reqs.error && !/does not exist|42P01|PGRST/i.test(String((reqs.error as { code?: string; message?: string }).code ?? "") + String((reqs.error as { message?: string }).message ?? ""))) return NextResponse.json({ ok: false, error: "Couldn't check what depends on these cues. Nothing was changed." }, { status: 503 });
  const set = new Set(ids);
  const rr = recs.error ? [] : ((recs.data ?? []) as { kind: string; data: Row }[]);
  const refs = {
    requirements: reqs.error ? 0 : (reqs.data ?? []).length,
    records: rr.filter((r) => ["comment", "task", "rehearsal_note", "script_block"].includes(r.kind) && set.has(String(r.data.targetId ?? r.data.cueId ?? ""))).length,
    splitParentChild: rr.filter((r) => r.kind === "timing_rule" && (set.has(String(r.data.cueId)) !== set.has(String(r.data.parentCueId ?? "")) && !!r.data.parentCueId)).length,
    stageClear: rr.filter((r) => r.kind === "stage_clear" && (set.has(String(r.data.fromCue)) || set.has(String(r.data.toCue)))).length,
  };

  let effect;
  let targetSessionId = "";
  if (body.action === "move") {
    if (typeof body.targetSessionId !== "string" || !body.targetSessionId) return NextResponse.json({ ok: false, error: "Choose which show to move into." }, { status: 400 });
    targetSessionId = body.targetSessionId;
    if (!((shows.data ?? []) as Row[]).some((s) => s.id === targetSessionId)) return NextResponse.json({ ok: false, error: "That show isn't part of this event." }, { status: 404 });
    if (showIds.length === 1 && showIds[0] === targetSessionId && !v.sectionId) return NextResponse.json({ ok: false, error: "Those cues are already in that show." }, { status: 400 });
    effect = moveEffect(ordered, { fromLabel: showIds.length === 1 ? label(showIds[0]) : "their shows", toLabel: label(targetSessionId), wholeSection: !!v.sectionId, sectionLabel, refs });
  } else effect = deleteEffect(ordered, { label: showIds.length === 1 ? label(showIds[0]) : "their shows", refs });
  if (body.confirm !== true) return NextResponse.json({ ok: true, preview: true, effect });

  // Confirm: the versions must be exactly the previewed ones for exactly these cues.
  const versions = v.versions;
  if (!versions || Object.keys(versions).length !== ids.length || ids.some((id) => versions[id] === undefined)) return NextResponse.json({ ok: false, error: "Preview the change first, then confirm it." }, { status: 400 });
  const locked = await lockGuard(db, auth.eventId, ids, auth.userId);
  if (locked) return locked;
  const name = await getUserDisplayName(db, auth.userId);
  const r = body.action === "move"
    ? await moveCuesAtomic(db, { eventId: auth.eventId, userId: auth.userId, versions, targetSessionId, targetPartitionId: typeof body.targetPartitionId === "string" ? body.targetPartitionId : null, sectionId: v.sectionId })
    : await deleteCuesAtomic(db, { eventId: auth.eventId, userId: auth.userId, userName: name, versions });
  if (r.kind === "unavailable") return NextResponse.json({ ok: false, code: "atomic_unavailable", error: "Moving or deleting several cues at once needs a database step that isn't installed yet, so nothing was changed. You can still copy, or change cues one at a time." }, { status: 501 });
  if (r.kind === "conflict") return NextResponse.json({ ok: false, code: "conflict", error: "A cue changed since you looked. Nothing was changed. Preview again." }, { status: 409 });
  if (r.kind === "refused") return NextResponse.json({ ok: false, code: "refused", error: `${r.reason} Nothing was changed.` }, { status: 409 });
  if (r.kind === "error") return NextResponse.json({ ok: false, error: "Something went wrong. It is not known whether anything changed: look at the shows before trying again." }, { status: 500 });
  const done = r.kind === "ok" ? r.moved : [];
  await appendHistory(db, { eventId: auth.eventId, kind: "cue", objectId: done[0] ?? ids[0], action: body.action === "move" ? "group-move" : "group-delete", actorId: auth.userId, actorName: name, summary: `${body.action === "move" ? "Moved" : "Deleted"} ${done.length} cue${done.length === 1 ? "" : "s"} together${body.action === "move" ? ` to ${label(targetSessionId)}` : ""}`, after: { cueIds: done } });
  await logActivityAs(db, auth.eventId, auth.userId, "programUpdate", `${body.action === "move" ? "Moved" : "Deleted"} ${done.length} cue${done.length === 1 ? "" : "s"} as a group`);
  return NextResponse.json({ ok: true, moved: done, effect });
}
