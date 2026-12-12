import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { generateShareToken, generateTvCode } from "@/lib/server/share-links";

const ALLOWED_EXPIRY_DAYS = [1, 3, 7, 30] as const;
const DEFAULT_EXPIRY_DAYS = 7;

// GET — list share links for one event (?eventId=...). Ownership of that
// event is required to see its links at all — a link belongs to the event
// it grants access to, not to "any operator" globally, now that different
// operators' events are isolated from each other.
export async function GET(request: Request) {
  const eventId = new URL(request.url).searchParams.get("eventId");
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;

  const supabase = supabaseAdmin();
  const { data, error } = await supabase
    .from("share_links")
    .select("*")
    .eq("event_id", auth.eventId)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, links: data });
}

// POST — generate a new share link for one event. Body: { eventId, expiresInDays?, label? }.
export async function POST(request: Request) {
  let body: { eventId?: unknown; expiresInDays?: unknown; label?: unknown; audience?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }

  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "owner");
  if (auth instanceof NextResponse) return auth;

  const expiresInDays = ALLOWED_EXPIRY_DAYS.includes(body.expiresInDays as (typeof ALLOWED_EXPIRY_DAYS)[number])
    ? (body.expiresInDays as (typeof ALLOWED_EXPIRY_DAYS)[number])
    : DEFAULT_EXPIRY_DAYS;
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 80) : null;

  // Only an explicit "backstage" widens what the link may show (presenter contacts, green-room screen only). Anything
  // else is a public link: the stored row simply has no audience, which every reader treats as public.
  const backstage = body.audience === "backstage";

  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  // The TV code must be unique among live shares, and only 1,000,000 values
  // exist, so a collision is a real (if rare) outcome rather than an
  // impossibility. The partial unique index on tv_code makes the database
  // the arbiter: two concurrent creations can never both keep the same
  // code, and the loser (Postgres 23505) simply draws a fresh code and token
  // and inserts again. Nothing about the code is logged.
  const admin = supabaseAdmin();
  for (let attempt = 0; attempt < 8; attempt++) {
    const { data, error } = await admin
      .from("share_links")
      .insert({
        token: generateShareToken(),
        tv_code: generateTvCode(),
        label,
        event_id: auth.eventId,
        created_by: auth.userId,
        expires_at: expiresAt,
        ...(backstage ? { audience: "backstage" } : {}),
      })
      .select("*")
      .single();

    if (!error) return NextResponse.json({ ok: true, link: data });
    if (backstage && (error.code === "42703" || error.code === "PGRST204")) {
      // The audience column does not exist yet (prepared migration not applied): refuse rather than silently make a public link.
      return NextResponse.json({ ok: false, error: "Backstage links aren't switched on for this database yet. A normal link was NOT created." }, { status: 501 });
    }
    if (error.code !== "23505") {
      console.error("share link insert failed:", error.code, error.message);
      break;
    }
  }
  return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
}
