import { NextResponse } from "next/server";
import { auditoriumRefusal, isAuditoriumViolation, auditoriumViolationResponse } from "@/lib/server/auditorium-guard";
import { lockGuard } from "@/lib/server/row-locks";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { programUpdateSchema, toProgramRow, type ProgramInput } from "@/lib/validation/program";
import { mergeFields } from "@/lib/plan/field-merge";
import { casUpdateProgram } from "@/lib/server/program-write";
import { readAuthorizedContact } from "@/lib/server/contacts";
import { snapshotToTrash } from "@/lib/server/trash";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { requiredFieldRefusal } from "@/lib/server/cue-form-policy";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const eventId = (json as Record<string, unknown> | null)?.eventId;
  const auth = await requireEventAccess(typeof eventId === "string" ? eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;

  const parsed = programUpdateSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, errors: parsed.error.flatten() }, { status: 400 });
  }

  const clientVersion = (json as Record<string, unknown>).version;
  if (typeof clientVersion !== "number") {
    return NextResponse.json({ ok: false, error: "Missing version" }, { status: 400 });
  }

  const supabase = supabaseAdmin();
  // Settings 03: the room must belong to THIS event (null is "No auditorium"); a foreign or missing one is refused before anything is locked or written.
  const roomRefusal = await auditoriumRefusal(supabase, auth.eventId, parsed.data.auditoriumId);
  if (roomRefusal) return roomRefusal;
  // Settings 05: a cue FORM edit (it carries `base`) is held to this event's required fields, judged on the fields the save carries. Other writers are not (see lib/server/cue-form-policy.ts).
  const formBase = (json as Record<string, unknown>).base;
  if (formBase && typeof formBase === "object" && !Array.isArray(formBase)) {
    const carried = new Set(Object.keys(parsed.data).filter((k) => k in (json as Record<string, unknown>)));
    const requiredRefusal = await requiredFieldRefusal(supabase, auth.eventId, parsed.data as Record<string, unknown>, carried);
    if (requiredRefusal) return requiredRefusal;
  }
  // KF-066: a cue someone else has locked is not written; the answer says who and until when.
  const locked = await lockGuard(supabase, auth.eventId, [id], auth.userId);
  if (locked) return locked;

  // Reassigning a program to a different session/partition is a real edit
  // path (drag it into a new section via the form, not just move_program's
  // drag-and-drop) — but the row-scoping .eq("event_id", auth.eventId)
  // below only controls *which row* can be updated, not what values get
  // written into it. Without this check, an editor could point their own
  // event's program at another event's session/partition id, producing a
  // row whose event_id and session_id/partition_id disagree and silently
  // polluting that other event's session-scoped queries. Same check
  // programs/move/route.ts already does before calling move_program.
  if (parsed.data.sessionId !== undefined) {
    const { data: ownedSession } = await supabase
      .from("sessions")
      .select("id")
      .eq("id", parsed.data.sessionId)
      .eq("event_id", auth.eventId)
      .maybeSingle();
    if (!ownedSession) {
      return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
    }
  }
  if (parsed.data.partitionId) {
    const { data: ownedPartition } = await supabase
      .from("partitions")
      .select("id")
      .eq("id", parsed.data.partitionId)
      .eq("event_id", auth.eventId)
      .maybeSingle();
    if (!ownedPartition) {
      return NextResponse.json({ ok: false, error: "Section not found" }, { status: 404 });
    }
  }

  // event_id is included in the match too, not just id — id alone is a
  // sufficiently random uuid that guessing one is impractical, but this is
  // the difference between "impractical" and "impossible": without it, a
  // known/leaked program id from a *different* event would still update
  // here as long as the version happened to match.
  // C-001: only what the client SENT is written. The validator fills defaults for omitted fields (duration 0, status confirmed, A/V flags false...), and a default is not an edit.
  const cas = await casUpdateProgram(supabase, { id, eventId: auth.eventId, version: clientVersion, patch: toProgramRow(sentOnly(parsed.data, json as Record<string, unknown>)) });
  const error = cas.kind === "error" ? cas.error : null;
  const data = cas.kind === "ok" ? [cas.row] : [];
  if (error) {
    if (isAuditoriumViolation(error)) return auditoriumViolationResponse(error);
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if (!data || data.length === 0) {
    // Inventory KF-118: the stored version moved on. When the form says what it LOADED (`base`), judge each field on its
    // own instead of refusing the whole save: independent changes merge, a field both people changed is returned as a
    // conflict (yours / theirs) and nothing is written.
    const base = (json as Record<string, unknown>).base;
    if (base && typeof base === "object" && !Array.isArray(base)) {
      const merged = await tryMerge(supabase, id, auth.eventId, toProgramRow(base as Partial<ProgramInput>), toProgramRow(sentOnly(parsed.data, json as Record<string, unknown>)));
      if (merged.status === "conflict") {
        return NextResponse.json({ ok: false, code: "field_conflict", error: "Someone else changed the same fields you did. Choose which to keep.", conflicts: merged.conflicts }, { status: 409 });
      }
      if (merged.status === "contact-unverifiable") {
        return NextResponse.json({ ok: false, code: "contact_unverifiable", error: "Couldn't check the presenter contact against the latest version, so nothing was saved. Try again in a moment." }, { status: 409 });
      }
      if (merged.status === "merged") {
        await logActivityAs(supabase, auth.eventId, auth.userId, "programUpdate", `Updated "${merged.row.name}" (merged with another edit${merged.kept.length ? `; kept their change to ${merged.kept.join(", ")}` : ""})`);
        return NextResponse.json({ ok: true, program: merged.row, merged: true, keptTheirs: merged.kept });
      }
    }
    return NextResponse.json(
      { ok: false, error: "This item was changed by someone else. Reload the cue sheet and try again." },
      { status: 409 }
    );
  }
  await logActivityAs(supabase, auth.eventId, auth.userId, "programUpdate", `Updated "${data[0].name}"`);
  return NextResponse.json({ ok: true, program: data[0] });
}

type MergeOutcome =
  | { status: "merged"; row: { name: string } & Record<string, unknown>; kept: string[] }
  | { status: "conflict"; conflicts: { field: string; yours: unknown; theirs: unknown }[] }
  | { status: "contact-unverifiable" }
  | { status: "none" };

// Only what the client actually SENT takes part in a merge: the validator fills defaults for omitted fields, and a default
// is not an edit. (An ordinary save keeps its existing behaviour.)
function sentOnly<T extends object>(parsed: T, sent: Record<string, unknown>): Partial<ProgramInput> {
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => k in sent)) as Partial<ProgramInput>;
}

const sameValue = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

// One bounded attempt, itself guarded by the stored version (casUpdateProgram): if the row moves again while merging
// (including a racing contact change, which also bumps the version), the answer is the plain "changed by someone else"
// 409, never a blind overwrite. The presenter contact is compared like every other field, using the AUTHORIZED read
// (restricted table after the migration, column before); when this person did not change it, it is left out of the
// comparison entirely, and when it cannot be read the save is refused rather than guessed.
async function tryMerge(supabase: ReturnType<typeof supabaseAdmin>, id: string, eventId: string, base: Record<string, unknown>, intent: Record<string, unknown>): Promise<MergeOutcome> {
  const { data: stored, error } = await supabase.from("programs").select("*").eq("id", id).eq("event_id", eventId).maybeSingle();
  if (error || !stored) return { status: "none" };
  const storedRow = { ...(stored as Record<string, unknown>) };
  const baseCmp = { ...base };
  const intentCmp = { ...intent };
  const contactChanged = "presenter_contact" in intent && !sameValue(intent.presenter_contact, base.presenter_contact);
  if (contactChanged) {
    const read = await readAuthorizedContact(supabase, eventId, id, (stored as { presenter_contact?: string | null }).presenter_contact);
    if (!read.ok) return { status: "contact-unverifiable" };
    storedRow.presenter_contact = read.value;
  } else {
    delete baseCmp.presenter_contact;
    delete intentCmp.presenter_contact;
  }
  const result = mergeFields(baseCmp, intentCmp, storedRow);
  if (!result.ok) return { status: "conflict", conflicts: result.conflicts };
  if (Object.keys(result.apply).length === 0) return { status: "merged", row: stored as { name: string } & Record<string, unknown>, kept: result.kept };
  const cas = await casUpdateProgram(supabase, { id, eventId, version: (stored as { version: number }).version, patch: result.apply });
  if (cas.kind !== "ok") return { status: "none" };
  return { status: "merged", row: cas.row as { name: string } & Record<string, unknown>, kept: result.kept };
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const eventId = new URL(request.url).searchParams.get("eventId");
  const auth = await requireEventAccess(eventId, "editor");
  if (auth instanceof NextResponse) return auth;

  // Routes through the delete_program RPC rather than a bare `.delete()` —
  // deleting a program leaves a gap in its session's sort_order that
  // getNext/getOnDeck's "+1/+2" arithmetic (lib/types.ts) can't see across,
  // and if the deleted item was the live one, its currentOrder pointer is
  // left dangling: getLive() then returns null exactly like "not started"
  // does, while live_state still says the session is in progress, so the
  // Operator Console and Remote end up asserting two contradictory things
  // at once. The RPC renumbers the remaining rows and adjusts currentOrder
  // only when necessary to keep pointing at the same logical item — see
  // its own definition (migration delete_program_add_event_scoping) for
  // the full reasoning.
  const supabase = supabaseAdmin();
  const locked = await lockGuard(supabase, auth.eventId, [id], auth.userId);
  if (locked) return locked;
  // Captured before delete_program runs — the row (and its name) is gone
  // afterward, and the activity entry should say what was removed, not
  // just that something was.
  const { data: existing } = await supabase.from("programs").select("*").eq("id", id).eq("event_id", auth.eventId).maybeSingle();
  // KF-064: keep a snapshot so the cue can be restored. If the safety net cannot be written the delete still proceeds (the existing undo toast is
  // unchanged) and the answer says restore is not available for this one; it never claims a restore point that does not exist.
  const actorName = await getUserDisplayName(supabase, auth.userId);
  // KF-05: the presenter contact is erased with the cue (restricted table), so it is read now and kept in the snapshot. If it cannot be read the delete does not go ahead: a restore that silently lacks the
  // contact is worse than asking the person to try again, and nothing has been changed yet.
  let presenterContact: string | null = null;
  if (existing) {
    const read = await readAuthorizedContact(supabase, auth.eventId, id, (existing as { presenter_contact?: string | null }).presenter_contact);
    if (!read.ok) return NextResponse.json({ ok: false, error: "Couldn't read this cue's presenter contact, so nothing was deleted. Try again in a moment." }, { status: 503 });
    presenterContact = read.value;
  }
  const trash = existing ? await snapshotToTrash(supabase, { eventId: auth.eventId, row: existing as Record<string, unknown>, userId: auth.userId, userName: actorName, presenterContact }) : "disabled";
  const { error } = await supabase.rpc("delete_program", { p_id: id, p_event_id: auth.eventId });
  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  await logActivityAs(supabase, auth.eventId, auth.userId, "programDelete", `Removed "${(existing as { name?: string } | null)?.name ?? "an item"}" from the cue sheet`);
  await appendHistory(supabase, { eventId: auth.eventId, kind: "cue", objectId: id, action: "delete", actorId: auth.userId, actorName, summary: `Deleted "${(existing as { name?: string } | null)?.name ?? "a cue"}"${trash === "saved" ? " (restorable)" : ""}` });
  return NextResponse.json({ ok: true, restorable: trash === "saved" });
}
