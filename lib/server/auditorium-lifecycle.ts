import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingFunction } from "@/lib/server/db-errors";
import { isUuid, parseAuditoriumRow } from "@/lib/domain/auditoriums";

// Delete and Restore of one room. The whole decision (version, usage, name collision) is made INSIDE the database function under a row lock, never from a count the browser or this route took earlier.
// This file only turns the function's answer into an HTTP answer. A database without the function says "not enabled" (501), never a guess.
type Fn = "delete_auditorium" | "restore_auditorium";
export async function runLifecycle(db: SupabaseClient, fn: Fn, eventId: string, id: string, expected: unknown, allowDuplicate: boolean): Promise<NextResponse> {
  if (!isUuid(id)) return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which version of the room this change was made from. Nothing was changed." }, { status: 400 });
  const args = fn === "delete_auditorium" ? { p_event_id: eventId, p_id: id, p_expected_version: expected } : { p_event_id: eventId, p_id: id, p_expected_version: expected, p_allow_duplicate: allowDuplicate };
  const r = await db.rpc(fn, args);
  if (r.error) {
    if (missingFunction(r.error)) return NextResponse.json({ ok: false, code: "disabled", error: "Deleting and restoring rooms isn't enabled on this database yet. Nothing was changed." }, { status: 501 });
    console.error(r.error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed. Refresh the list to see where things stand." }, { status: 500 });
  }
  const j = r.data as { status?: string; uses?: number; duplicates?: number; row?: unknown } | null;
  const row = parseAuditoriumRow(j?.row, eventId);
  const current = row ?? undefined;
  switch (j?.status) {
    case "deleted":
    case "restored": {
      // The row must state the state it reports: deleted_at set after a delete, explicitly null after a restore.
      const rawRow = j?.row as Record<string, unknown> | null | undefined;
      const stated = !!rawRow && Object.prototype.hasOwnProperty.call(rawRow, "deleted_at") && (j?.status === "deleted" ? row?.deletedAt !== null : rawRow.deleted_at === null);
      return row && stated ? NextResponse.json({ ok: true, auditorium: j!.row }) : NextResponse.json({ ok: false, error: "Something went wrong. Refresh the list to see where things stand." }, { status: 500 });
    }
    case "in_use":
      return NextResponse.json({ ok: false, code: "auditorium_in_use", uses: j.uses ?? null, error: `This room is used by ${j.uses ?? "some"} cue${j.uses === 1 ? "" : "s"}, so it was not deleted. Nothing was changed.`, current }, { status: 409 });
    case "conflict":
      return NextResponse.json({ ok: false, code: "auditorium_conflict", error: "This room was changed somewhere else since you opened it. Nothing was changed.", current }, { status: 409 });
    case "already_deleted":
      return NextResponse.json({ ok: false, code: "auditorium_already_deleted", error: "This room is already deleted. Nothing was changed.", current }, { status: 409 });
    case "not_deleted":
      return NextResponse.json({ ok: false, code: "auditorium_not_deleted", error: "This room is not deleted. Nothing was changed.", current }, { status: 409 });
    case "name_in_use":
      return NextResponse.json({ ok: false, code: "auditorium_name_in_use", duplicates: j.duplicates ?? null, error: "Another active room already has this name. Nothing was restored.", current }, { status: 409 });
    case "not_found":
      return NextResponse.json({ ok: false, error: "Auditorium not found" }, { status: 404 });
    default:
      return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed. Refresh the list to see where things stand." }, { status: 500 });
  }
}
