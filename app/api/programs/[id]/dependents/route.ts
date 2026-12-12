import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { cueDependents, dependentsSentence } from "@/lib/server/dependents";

// GET ?eventId= : what hangs on this cue, for the delete confirmation (KF-065). Read-only.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireEventAccess(new URL(request.url).searchParams.get("eventId"), "viewer");
  if (auth instanceof NextResponse) return auth;
  const r = await cueDependents(supabaseAdmin(), auth.eventId, id);
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't check what depends on this cue." }, { status: 503 });
  return NextResponse.json({ ok: true, ...r.value, sentence: dependentsSentence(r.value) });
}
