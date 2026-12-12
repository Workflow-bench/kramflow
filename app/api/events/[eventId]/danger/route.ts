import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { parseDeletePreviewRow } from "@/lib/domain/event-danger";

// Settings 12: what deleting this event would remove, read from this database, for its owner only. Read-only. Counts that
// cannot be read are an error, never zero. The returned baseline must come back with the delete.
const NO_STORE = { "cache-control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  const fail = (status: number, code: string, error: string) => NextResponse.json({ ok: false, code, error }, { status, headers: NO_STORE });
  const { data, error } = await supabaseAdmin().rpc("event_delete_preview", { p_event_id: eventId, p_actor: auth.userId });
  if (error) {
    if (missingFunction(error) || notEnabled(error)) return fail(501, "disabled", "Deleting events isn't switched on for this database yet.");
    console.error(error);
    return fail(503, "unavailable", "Couldn't read what this event holds.");
  }
  const status = (data as { status?: string } | null)?.status;
  if (status === "not_found") return fail(404, "not_found", "Event not found.");
  if (status === "not_owner") return fail(403, "not_owner", "You are no longer the owner of this event.");
  const preview = parseDeletePreviewRow(data, eventId);
  if (!preview) return fail(503, "unavailable", "Couldn't read what this event holds.");
  return NextResponse.json({ ok: true, preview }, { headers: NO_STORE });
}
