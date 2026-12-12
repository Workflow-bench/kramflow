import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { parseTransferPreviewRow, UUID } from "@/lib/domain/event-danger";

// Inventory KF-288, hardened in Settings 12: hand the event to another member. The current owner, the typed event name,
// the target's accepted membership as it was reviewed, the ownership change, the old owner becoming an editor and the
// activity entry are all checked and written by ONE database transaction
// (supabase/migrations/20261209090000_event_delete_transfer_safety.sql). Nothing is retried here.
const NO_STORE = { "cache-control": "no-store" };
const refuse = (status: number, code: string, error: string) => NextResponse.json({ ok: false, code, error }, { status, headers: NO_STORE });
const OFF = "Transferring ownership isn't switched on for this database yet.";

/** Who the owner can hand over to: accepted members of this event, read-only. */
export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().rpc("event_transfer_preview", { p_event_id: auth.eventId, p_actor: auth.userId });
  if (error) {
    if (missingFunction(error) || notEnabled(error)) return refuse(501, "disabled", OFF);
    console.error(error);
    return refuse(503, "unavailable", "Couldn't read the members of this event.");
  }
  const status = (data as { status?: string } | null)?.status;
  if (status === "not_found") return refuse(404, "not_found", "Event not found.");
  if (status === "not_owner") return refuse(403, "not_owner", "You are no longer the owner of this event.");
  const transfer = parseTransferPreviewRow(data, auth.eventId);
  if (!transfer) return refuse(503, "unavailable", "Couldn't read the members of this event.");
  return NextResponse.json({ ok: true, transfer }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  let body: Record<string, unknown> | null = null;
  try {
    const raw: unknown = await request.json();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) body = raw as Record<string, unknown>;
  } catch { /* handled below */ }
  const { eventId: named, toUserId, confirmName, targetBaseline, operationId } = body ?? {};
  if (typeof toUserId !== "string" || !UUID.test(toUserId)) return refuse(400, "target_required", "Choose who becomes the owner. Nothing was changed.");
  if (typeof confirmName !== "string" || typeof targetBaseline !== "string" || typeof operationId !== "string" || !UUID.test(operationId)) {
    return refuse(400, "confirmation_required", "Review the new owner and confirm with the event's name. Nothing was changed.");
  }
  if (named !== auth.eventId) return refuse(400, "wrong_event", "This confirmation was made for a different event. Nothing was changed.");
  if (toUserId === auth.userId) return refuse(400, "same", "You already own this event. Nothing was changed.");

  const admin = supabaseAdmin();
  let actorName = "Owner";
  try { actorName = (await getUserDisplayName(admin, auth.userId)) || actorName; } catch { /* the activity entry keeps the generic name */ }
  const { data, error } = await admin.rpc("transfer_event_owner_checked", { p_event_id: auth.eventId, p_from: auth.userId, p_to: toUserId, p_name: confirmName, p_target_baseline: targetBaseline, p_actor_name: actorName });
  if (error) {
    if (missingFunction(error) || notEnabled(error)) return refuse(501, "disabled", `${OFF} Nothing was changed.`);
    if (["55P03", "40P01", "40001"].includes(error.code ?? "")) return refuse(409, "busy", "The event was being changed at the same moment. Nothing was changed. Review it again.");
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. It is not confirmed whether ownership changed." }, { status: 500 });
  }
  const status = (data as { status?: string; owner_id?: string } | null)?.status;
  if (status === "transferred" && (data as { owner_id?: string }).owner_id === toUserId) {
    return NextResponse.json({ ok: true, transferred: true, eventId: auth.eventId, ownerId: toUserId, operationId }, { headers: NO_STORE });
  }
  const refusal: Record<string, [number, string]> = {
    target_not_member: [409, "That person is no longer an accepted member of this event. Nothing was changed."],
    changed: [409, "That member's details changed since you reviewed them. Nothing was changed. Review them again."],
    name_mismatch: [400, "Type the event's current name exactly to confirm. Nothing was changed."],
    owner_email_unavailable: [409, "Your account has no email address, so you can't be kept on as an editor. Nothing was changed."],
    not_owner: [403, "You are no longer the owner of this event. Nothing was changed."],
    not_found: [404, "Event not found. Nothing was changed."],
    same: [400, "You already own this event. Nothing was changed."],
  };
  const known = refusal[status ?? ""];
  if (!known) return NextResponse.json({ ok: false, error: "Something went wrong. It is not confirmed whether ownership changed." }, { status: 500 });
  return refuse(known[0], status === "name_mismatch" ? "confirm" : status!, known[1]);
}
