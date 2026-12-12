import { NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/server/require-auth";
import { eventLimitForTier } from "@/lib/server/plan-limits";
import { supabaseAdmin } from "@/lib/supabase/server";
import { provisionDisplayTypeRows } from "@/lib/server/display-type-state";

// GET — every event this operator can actually open: owned, plus accepted
// collaborations. Previously owner-only ("fixing collaborator visibility
// is a data-layer change, not a nav one" — components/operator/
// event-identity.tsx's own prior comment on this exact gap) — a
// collaborator had real, working access to an event (requireEventAccess
// grants it, RLS grants it) but no way to ever find it from their own
// Dashboard or event switcher without being handed the direct URL.
// `role` on each returned event tells the client which actions are
// theirs — owner-only affordances (delete, settings) stay gated on it
// client-side, on top of the server already enforcing it on every
// mutating route regardless of what this list shows. Also relies on
// "owner select" RLS as a second, independent boundary (supabase/
// schema.sql) — the owner_id/user_id filters below aren't the only thing
// standing between operators.
export async function GET() {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const { user } = auth;

  const admin = supabaseAdmin();
  const [ownedResult, collabResult] = await Promise.all([
    admin.from("events").select("*").eq("owner_id", user.id).order("created_at", { ascending: false }),
    admin
      .from("event_collaborators")
      .select("role, event:events(*)")
      .eq("user_id", user.id)
      .eq("status", "accepted"),
  ]);
  if (ownedResult.error) {
    console.error(ownedResult.error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if (collabResult.error) {
    console.error(collabResult.error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }

  const owned = (ownedResult.data ?? []).map((e) => ({ ...e, role: "owner" as const }));
  const collaborating = (collabResult.data ?? [])
    .filter((c) => c.event)
    .map((c) => ({ ...(c.event as object), role: c.role as "editor" | "viewer" }));
  const events = [...owned, ...collaborating].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  return NextResponse.json({ ok: true, events });
}

// POST — create a new event, owned by the caller. Provisions its
// live_state/display_state rows in the same request (every other column
// on both tables has a DB default — see the migration — so this is a
// bare insert of just event_id).
export async function POST(request: Request) {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const { user } = auth;

  let body: { name?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // name is optional — falls back below.
  }
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : "Untitled Event";

  const admin = supabaseAdmin();

  // Enforced here, not in the UI — this route (via the service-role
  // client) is the only path that can insert into events at all, so this
  // check can't be routed around by hitting the API directly instead of
  // clicking the "Create Event" button. The tier read and the count are
  // both fresh per request (no caching) since this only runs on the
  // low-frequency create path, not a hot loop.
  const { data: profile } = await admin.from("profiles").select("tier").eq("id", user.id).single();
  const limit = eventLimitForTier(profile?.tier);
  const { count, error: countError } = await admin
    .from("events")
    .select("*", { count: "exact", head: true })
    .eq("owner_id", user.id);
  if (countError) {
    console.error(countError);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if ((count ?? 0) >= limit) {
    return NextResponse.json(
      {
        ok: false,
        error: `You've reached the limit of ${limit} events for your plan. Delete an existing event to create a new one.`,
      },
      { status: 403 }
    );
  }

  // KF-023: the account's default clock format is COPIED into a new event (the zone is inherited live instead, while the event has none). Read failures or a
  // missing table just mean no default: the event is created as it always was.
  let newEvent: Record<string, unknown> = { owner_id: user.id, name };
  const defaults = await admin.from("account_defaults").select("defaults").eq("owner_user_id", user.id).maybeSingle();
  const tf = (defaults.data as { defaults?: { timeFormat?: unknown } } | null)?.defaults?.timeFormat;
  if (!defaults.error && (tf === "12h" || tf === "24h")) newEvent = { ...newEvent, time_format: tf };
  let { data: event, error } = await admin.from("events").insert(newEvent).select("*").single();
  if (error && "time_format" in newEvent) ({ data: event, error } = await admin.from("events").insert({ owner_id: user.id, name }).select("*").single()); // the column isn't there yet
  if (error || !event) {
    return NextResponse.json({ ok: false, error: error?.message ?? "Failed to create event" }, { status: 500 });
  }

  const [liveStateResult, displayStateResult] = await Promise.all([
    admin.from("live_state").insert({ event_id: event.id }),
    admin.from("display_state").insert({ event_id: event.id }),
  ]);
  const displayTypeResult = liveStateResult.error || displayStateResult.error
    ? null
    : await provisionDisplayTypeRows(admin, event.id);
  if (liveStateResult.error || displayStateResult.error || (displayTypeResult && !displayTypeResult.ok)) {
    // Roll back the event row rather than leave a half-provisioned event
    // an operator can select but that 500s the moment they open it.
    await admin.from("events").delete().eq("id", event.id);
    const message =
      liveStateResult.error?.message ??
      displayStateResult.error?.message ??
      (displayTypeResult && !displayTypeResult.ok ? displayTypeResult.error : "Failed to provision event");
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, event });
}
