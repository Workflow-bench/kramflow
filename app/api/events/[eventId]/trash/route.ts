import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listTrash, restoreFromTrash } from "@/lib/server/trash";
import { appendHistory } from "@/lib/server/object-history";
import { logActivityAs } from "@/lib/server/activity-log";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// GET: deleted cues that can still be restored. POST {trashId}: restore one (editor). Editorial only.
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const r = await listTrash(supabaseAdmin(), auth.eventId);
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, entries: [] });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read deleted cues." }, { status: 503 });
  return NextResponse.json({ ok: true, enabled: true, entries: r.entries });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const body = (await request.json().catch(() => null)) as { trashId?: unknown } | null;
  if (!body || typeof body.trashId !== "string") return NextResponse.json({ ok: false, error: "Missing trashId" }, { status: 400 });
  const db = supabaseAdmin();
  const r = await restoreFromTrash(db, { eventId: auth.eventId, trashId: body.trashId, userId: auth.userId });
  switch (r.kind) {
    case "restored": {
      await appendHistory(db, { eventId: auth.eventId, kind: "cue", objectId: r.programId, action: "restore", actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: r.placement === "original_section" ? "Restored a deleted cue into its section" : "Restored a deleted cue at the end of its show" });
      await logActivityAs(db, auth.eventId, auth.userId, "programRestore", "Restored a deleted cue");
      return NextResponse.json({ ok: true, programId: r.programId, placement: r.placement, note: r.placement === "original_section" ? "Restored at the end of its section. Move it where it belongs; nothing that happened live is replayed." : "Restored at the end of its show, without a section (its section has later cues). Move it where it belongs; nothing that happened live is replayed." });
    }
    case "not_found": return NextResponse.json({ ok: false, error: "That deleted cue was already restored or is gone." }, { status: 404 });
    case "session_gone": return NextResponse.json({ ok: false, error: "Its show was deleted, so the cue can't be put back there." }, { status: 409 });
    case "room_deleted": return NextResponse.json({ ok: false, code: "auditorium_deleted", error: "The room this cue used was deleted, so it can't be put back yet. Restore the room in Settings, Auditoriums, then restore the cue. Nothing was changed." }, { status: 409 });
    case "id_in_use": return NextResponse.json({ ok: false, error: "A cue with that identity already exists." }, { status: 409 });
    case "migration_required": return NextResponse.json({ ok: false, code: "migration_required", error: "Restoring deleted cues needs a database update (migration 20261220090000_trash_keeps_presenter_contact) that is not installed on this database yet. Nothing was changed." }, { status: 503 });
    default: return NextResponse.json({ ok: false, error: "Couldn't restore. Nothing was changed. The deleted cue and its presenter contact are still saved; try again." }, { status: 500 });
  }
}
