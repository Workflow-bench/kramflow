import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { verifyDisplayAccess } from "@/lib/server/verify-display-access";
import { missingColumn } from "@/lib/server/db-errors";

// POST register-or-heartbeat, upsert by id. Still no requireAuth() — called
// automatically every 15s by every display page — but display_registry is
// now one event's set of connected devices, not a global list, so
// event_id is resolved via a token or an owned eventId rather than
// accepted as a bare client parameter. Token access is intentional and
// narrow: a display registering or heartbeating itself for its own event.
// It writes only this display's own registry row (name/type/room/latency),
// never show state and never commands (pendingCommand is owner-only in
// registry/[id]). See the list in lib/server/verify-display-access.ts.
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const access = await verifyDisplayAccess(
    typeof body.token === "string" ? body.token : undefined,
    typeof body.eventId === "string" ? body.eventId : undefined
  );
  if (!access.ok) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 403 });

  const id = body.id;
  if (typeof id !== "string" || !id) {
    return NextResponse.json({ ok: false, error: "id is required" }, { status: 400 });
  }

  // use-time-sync.ts's latencyMs is roundTripMs/2 — often a non-integer
  // (e.g. 22.5) — but latency_ms is an `integer` column, which Postgres
  // rejects a fractional value for. Round it; sub-millisecond precision
  // isn't meaningful here anyway.
  const latencyMs = typeof body.latencyMs === "number" ? Math.round(body.latencyMs) : null;

  const supabase = supabaseAdmin();
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { last_seen_at: now };
  if (typeof body.latencyMs === "number" || body.latencyMs === null) patch.latency_ms = latencyMs;
  if (typeof body.name === "string") patch.name = body.name;
  if (typeof body.type === "string") patch.type = body.type;
  if (body.room !== undefined) patch.room = body.room;
  // Prepared columns (20261104090000_p2_display_fleet.sql). Sent only when the display sent them; a database without them is retried below without them.
  const extra: Record<string, unknown> = {};
  if (typeof body.appVersion === "string") extra.app_version = body.appVersion.slice(0, 40);
  if (body.retired === true) { extra.retired_at = now; extra.pending_command = null; } // the screen's own confirmation also clears the command it just obeyed

  // Try the insert first rather than checking existence beforehand — a
  // select-then-branch here raced for real: two heartbeats for the same
  // display arriving close together (React re-mounting the registering
  // effect, a retried request) could both see "no existing row" and both
  // attempt an insert, the second failing on display_registry's primary
  // key with a 500 (confirmed live, not hypothetical). Falling back to an
  // update specifically on that unique-violation closes the race without
  // touching the update path's own semantics — it still only patches the
  // fields a given call actually sent, so a bare heartbeat (id + latency)
  // never clobbers a name set by a later rename. Requires the composite
  // (event_id, id) primary key (migration
  // display_registry_composite_primary_key) — the previous `id`-only key
  // would have let two different events' displays collide on this path.
  const { error: insertError } = await supabase.from("display_registry").insert({
    id,
    event_id: access.eventId,
    name: typeof body.name === "string" ? body.name : id,
    type: typeof body.type === "string" ? body.type : "custom",
    room: body.room ?? null,
    registered_at: now,
    last_seen_at: now,
    latency_ms: latencyMs,
  });

  if (insertError) {
    // 23505 = unique_violation — the only case that means "already
    // registered, update it instead." Anything else is a real failure.
    if (insertError.code !== "23505") {
      return NextResponse.json({ ok: false, error: insertError.message }, { status: 500 });
    }
    let { error: updateError } = await supabase
      .from("display_registry")
      .update({ ...patch, ...extra })
      .eq("id", id)
      .eq("event_id", access.eventId);
    if (updateError && Object.keys(extra).length > 0 && missingColumn(updateError)) {
      ({ error: updateError } = await supabase.from("display_registry").update(patch).eq("id", id).eq("event_id", access.eventId));
      if (!updateError && body.retired === true) return NextResponse.json({ ok: true, retiredRecorded: false });
    }
    if (updateError) return NextResponse.json({ ok: false, error: updateError.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
