import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { canonicalName, nameProblem } from "@/lib/domain/auditoriums";
import { missingColumn } from "@/lib/server/db-errors";

// GET: this event's rooms (viewer and up). POST: add a room (editor and up). Settings 03: the name has one policy (trimmed, non-empty plain text, at most 120 characters, never cut) and the
// answer to a create is the stored room, so the client can confirm it. Creating is NOT idempotent: the same request sent twice makes two rooms, so no caller may resend one it is unsure of.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const eventId = url.searchParams.get("eventId");
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  // `include=deleted` (Settings only) also lists the recoverable deleted rooms. Every other reader (the cue form's picker) gets ACTIVE rooms only.
  const withDeleted = url.searchParams.get("include") === "deleted";

  const supabase = supabaseAdmin();
  // Does this database have the delete lifecycle (the deleted_at column)? Without it every room is active and Delete is not offered.
  const probe = await supabase.from("auditoriums").select("deleted_at").limit(1);
  if (probe.error && !missingColumn(probe.error)) {
    console.error(probe.error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const lifecycle = !probe.error;
  const { data, error } = await supabase
    .from("auditoriums")
    .select("*")
    .eq("event_id", auth.eventId)
    .order("name", { ascending: true });
  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  const all = (data ?? []) as Array<Record<string, unknown>>;
  const active = all.filter((r) => !r.deleted_at);
  // How many cues use each active room, counted by the database per room (an unreadable count is `null`, never 0).
  const counted = await Promise.all(active.map(async (r) => {
    const c = await supabase.from("programs").select("id", { count: "exact", head: true }).eq("auditorium_id", r.id as string);
    return { ...r, uses: c.error || typeof c.count !== "number" ? null : c.count };
  }));
  return NextResponse.json({ ok: true, lifecycle, auditoriums: counted, ...(withDeleted && lifecycle ? { deleted: all.filter((r) => r.deleted_at) } : {}) });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });

  const { eventId, name } = body;
  const auth = await requireEventAccess(typeof eventId === "string" ? eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;

  const problem = typeof name === "string" ? nameProblem(name) : "Give the room a name.";
  if (problem) return NextResponse.json({ ok: false, error: problem, errors: { name: problem } }, { status: 400 });

  const supabase = supabaseAdmin();
  const { data, error } = await supabase
    .from("auditoriums")
    .insert({ name: canonicalName(name as string), event_id: auth.eventId })
    .select()
    .single();
  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, auditorium: data });
}
