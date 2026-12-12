import { NextResponse } from "next/server";
import { listLocks } from "@/lib/server/row-locks";
import { blockedBy } from "@/lib/domain/row-locks";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { COLOR_TAG_VALUES } from "@/lib/color-tags";

// Mirrors the enum columns bulk_update_programs' p_field allow-list
// (supabase/schema.sql) can target — everything else in that allow-list
// (presenter, hall_lights, etc.) is free text, so isn't listed here. Without
// this, an arbitrary string passed through `value` would be written
// straight into the column, bypassing the same enum the single-item PATCH
// (app/api/programs/[id]/route.ts, via lib/validation/program.ts) enforces.
const BULK_FIELD_ENUMS: Record<string, readonly string[]> = {
  status: ["confirmed", "draft", "cut", "tbd"],
  color_tag: COLOR_TAG_VALUES,
  video_sidescreen: ["none", "slides", "live_feed"],
  curtains: ["open", "closed"],
};

// Item 5's bulk-edit — two shapes depending on what's being changed:
//   { eventId, ids, field, value }   -> bulk_update_programs (color/status/etc.)
//   { eventId, ids, partitionId }    -> bulk_move_programs_to_partition
export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const { eventId, ids, field, value, partitionId, skipLocked } = (body ?? {}) as Record<string, unknown>;
  const auth = await requireEventAccess(typeof eventId === "string" ? eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;

  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string")) {
    return NextResponse.json({ ok: false, error: "ids must be a non-empty array of strings" }, { status: 400 });
  }
  let uniqueIds = [...new Set(ids)];

  const supabase = supabaseAdmin();

  // bulk_update_programs has no event-scoping of its own (see
  // supabase/schema.sql) — an id list mixing this event's programs with
  // another event's would otherwise silently edit both. Verified here,
  // once, before either RPC runs: every id must resolve to a program that
  // actually belongs to the authorized event.
  const { data: owned, error: ownedError } = await supabase
    .from("programs")
    .select("id")
    .eq("event_id", auth.eventId)
    .in("id", uniqueIds);
  if (ownedError) {
    console.error(ownedError);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if (!owned || owned.length !== uniqueIds.length) {
    return NextResponse.json({ ok: false, error: "One or more items don't belong to this event" }, { status: 403 });
  }

  // KF-058/059/066: rows another editor has locked are named, never silently written. By default the whole request is refused (423). With
  // skipLocked:true the unlocked rows are applied (still all-or-none among themselves) and the locked ones are reported as SKIPPED so they can be retried alone.
  let skipped: { programId: string; ownerName: string; reason: string; expiresAt: string }[] = [];
  const lockList = await listLocks(supabase, auth.eventId);
  if (lockList.enabled) {
    if (!lockList.ok) return NextResponse.json({ ok: false, code: "lock_check_failed", error: "Couldn't check for locked cues, so nothing was changed. Try again." }, { status: 503 });
    const held = blockedBy(lockList.locks, uniqueIds, auth.userId, Date.now());
    if (held.length > 0) {
      skipped = held.map((l) => ({ programId: l.programId, ownerName: l.ownerName, reason: l.reason, expiresAt: l.expiresAt }));
      if (skipLocked !== true) return NextResponse.json({ ok: false, code: "locked", error: `${held.length} cue${held.length === 1 ? " is" : "s are"} locked by another editor. Nothing was changed.`, locks: skipped }, { status: 423 });
      const heldIds = new Set(held.map((l) => l.programId));
      uniqueIds = uniqueIds.filter((id) => !heldIds.has(id));
      if (uniqueIds.length === 0) return NextResponse.json({ ok: true, applied: 0, skipped });
    }
  }

  if (typeof field === "string") {
    if (value !== null && typeof value !== "string") {
      return NextResponse.json({ ok: false, error: "value must be a string or null" }, { status: 400 });
    }
    const allowedValues = BULK_FIELD_ENUMS[field];
    if (allowedValues && value !== null && !allowedValues.includes(value)) {
      return NextResponse.json(
        { ok: false, error: `value must be one of: ${allowedValues.join(", ")}` },
        { status: 400 }
      );
    }
    const { data, error } = await supabase.rpc("bulk_update_programs", { p_ids: uniqueIds, p_field: field, p_value: value });
    if (error) {
      console.error(error);
      return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    }
    await logActivityAs(
      supabase,
      auth.eventId,
      auth.userId,
      "programBulkUpdate",
      `Set ${field} to "${value ?? "(none)"}" on ${uniqueIds.length} item${uniqueIds.length === 1 ? "" : "s"}`
    );
    return NextResponse.json({ ok: true, programs: data, applied: uniqueIds.length, ...(skipped.length ? { skipped } : {}) });
  }

  if (partitionId !== undefined) {
    if (partitionId !== null && typeof partitionId !== "string") {
      return NextResponse.json({ ok: false, error: "partitionId must be a string or null" }, { status: 400 });
    }
    if (partitionId !== null) {
      const { data: ownedPartition, error: partitionError } = await supabase
        .from("partitions")
        .select("id")
        .eq("id", partitionId)
        .eq("event_id", auth.eventId)
        .maybeSingle();
      if (partitionError) {
        console.error(partitionError);
        return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
      }
      if (!ownedPartition) {
        return NextResponse.json({ ok: false, error: "Section not found" }, { status: 404 });
      }
    }
    const { error } = await supabase.rpc("bulk_move_programs_to_partition", {
      p_event_id: auth.eventId,
      p_ids: uniqueIds,
      p_partition_id: partitionId,
    });
    if (error) {
      console.error(error);
      return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    }
    await logActivityAs(
      supabase,
      auth.eventId,
      auth.userId,
      "programBulkMove",
      `Moved ${uniqueIds.length} item${uniqueIds.length === 1 ? "" : "s"} to a different section`
    );
    return NextResponse.json({ ok: true, applied: uniqueIds.length, ...(skipped.length ? { skipped } : {}) });
  }

  return NextResponse.json({ ok: false, error: "Provide either { field, value } or { partitionId }" }, { status: 400 });
}
