import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { runLifecycle } from "@/lib/server/auditorium-lifecycle";

// POST: restore ONE room (editor and up). Says which version of the room it was made from; the database function decides under a row lock (see lib/server/auditorium-lifecycle.ts). Nothing is purged.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  return runLifecycle(supabaseAdmin(), "restore_auditorium", auth.eventId, id, body.expected_version, body.allow_duplicate === true);
}
