import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { outputBasisOf, screenOf } from "@/lib/server/display-projection";
import { receiptFor } from "@/lib/server/display-receipt";
import { describeFormat, normalizeFormat } from "@/lib/display-engine/format";

// GET ?displayId= | ?screen=&profileId= , &audience=public|backstage : exactly what that screen would receive, BEFORE a profile is assigned or changed (KF-245): the audience,
// the room, the fields (and the ones withheld, with why), the formatting, and which plan the screen follows. Reads the same tables the delivery path uses. Editors only.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const u = new URL(request.url).searchParams;
  const db = supabaseAdmin();
  let screenType = u.get("screen") ?? undefined;
  let room: string | null = null;
  let profileId = u.get("profileId");
  let name: string | null = null;
  const displayId = u.get("displayId");
  if (displayId) {
    const d = await db.from("display_registry").select("name, type, room, profile_id").eq("id", displayId).eq("event_id", auth.eventId).maybeSingle();
    if (d.error) return NextResponse.json({ ok: false, error: "Couldn't read that display." }, { status: 503 });
    if (!d.data) return NextResponse.json({ ok: false, error: "That display isn't part of this event." }, { status: 404 });
    const row = d.data as { name: string; type: string; room: string | null; profile_id: string | null };
    screenType = screenType ?? row.type; room = row.room; name = row.name; profileId = profileId ?? row.profile_id;
  }
  const screen = screenOf(screenType);
  const audience = u.get("audience") === "backstage" ? "backstage" : "public";
  let profile: { name: string; formatting: string } | null = null;
  if (profileId) {
    const p = await db.from("display_profiles").select("*").eq("id", profileId).eq("event_id", auth.eventId).maybeSingle();
    if (p.error) return NextResponse.json({ ok: false, error: "Couldn't read that profile." }, { status: 503 });
    if (p.data) profile = { name: String((p.data as Record<string, unknown>).name), formatting: describeFormat(normalizeFormat((p.data as Record<string, unknown>).format)) };
  }
  let basis = null;
  try {
    const sessions = await fetchSessions(db, auth.eventId, { contacts: "omit" });
    basis = await outputBasisOf(db, auth.eventId, sessions, null);
  } catch {
    basis = null;
  }
  return NextResponse.json({ ok: true, name, room, profile, receipt: receiptFor(screen, audience), basis, note: "Contact values are never shown in this preview, even for a screen that would receive them." });
}
