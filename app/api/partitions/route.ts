import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { createSection, readSection } from "@/lib/server/partitions";

// Manual sections. POST creates one (editor); GET ?eventId&id reads one back
// so a client that lost the answer can reconcile without sending a write.
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;

  const supabase = supabaseAdmin();
  const result = await createSection(supabase, { eventId: auth.eventId, sessionId: body.sessionId, id: body.id, label: body.label, startTime: body.startTime, allowDuplicateName: body.allowDuplicateName });
  if (!result.ok) {
    return NextResponse.json({ ok: false, code: result.code, error: result.message, errors: result.errors, existing: result.existing }, { status: result.status, headers: NO_STORE });
  }
  if (result.created) {
    await logActivityAs(supabase, auth.eventId, auth.userId, "section_create", `Added section “${result.section.label}”`);
  }
  return NextResponse.json({ ok: true, created: result.created, section: result.section }, { status: result.created ? 201 : 200, headers: NO_STORE });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const eventId = url.searchParams.get("eventId");
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const id = url.searchParams.get("id") ?? "";
  const found = await readSection(supabaseAdmin(), auth.eventId, id);
  if (!found.ok) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500, headers: NO_STORE });
  return NextResponse.json({ ok: true, section: found.section }, { headers: NO_STORE });
}
