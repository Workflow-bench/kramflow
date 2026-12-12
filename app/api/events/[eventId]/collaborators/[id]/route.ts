import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { isUuid } from "@/lib/domain/auditoriums";
import { callMembership, NO_STORE, publicRow, refusal } from "@/lib/server/collaborator-membership";

// One roster row. Owner only. Every change names the version the owner saw; the database decides under a row lock whether it still applies.
//   PATCH  change an ACCEPTED member's base role (editor or viewer). The additive scoped grants are a separate thing and are not touched.
//   DELETE revoke a pending invitation or remove an accepted member (their scoped grants go in the same transaction).
// The owner is never a roster row and cannot be changed or removed here; ownership moves only through the transfer workflow.
const guard = async (eventId: string, id: string) => {
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  if (!isUuid(id)) return NextResponse.json({ ok: false, code: "collaborator_gone", error: "That person or invitation no longer exists. Nothing was changed." }, { status: 404, headers: NO_STORE });
  return auth;
};
const baseline = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null);
const needBaseline = () => NextResponse.json({ ok: false, code: "baseline_required", error: "Say which version of this row the change was made from. Nothing was changed." }, { status: 400, headers: NO_STORE });

export async function PATCH(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await guard(eventId, id);
  if (auth instanceof NextResponse) return auth;
  let b: { expectedVersion?: unknown; role?: unknown } = {};
  try { b = await request.json(); } catch { return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE }); }
  const v = baseline(b.expectedVersion);
  if (v === null) return needBaseline();
  if (b.role !== "editor" && b.role !== "viewer") return NextResponse.json({ ok: false, code: "bad_role", error: "The role must be editor or viewer. Nothing was changed." }, { status: 400, headers: NO_STORE });
  const admin = supabaseAdmin();
  const r = await callMembership(admin, "collab_change_role", { p_event_id: eventId, p_id: id, p_expected_version: v, p_role: b.role });
  if (r.kind === "response") return r.response;
  const refused = refusal(r.data, "changed");
  if (refused) return refused;
  const row = publicRow(r.data.row);
  if (!row || (r.data.status !== "changed" && r.data.status !== "unchanged")) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE });
  if (r.data.status === "changed") await logActivityAs(admin, eventId, auth.userId, "collaboratorRole", `Changed ${row.invited_email} to ${row.role}`);
  return NextResponse.json({ ok: true, changed: r.data.status === "changed", collaborator: row }, { headers: NO_STORE });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await guard(eventId, id);
  if (auth instanceof NextResponse) return auth;
  const v = baseline(Number(new URL(request.url).searchParams.get("expectedVersion")));
  if (v === null) return needBaseline();
  const admin = supabaseAdmin();
  const r = await callMembership(admin, "collab_remove", { p_event_id: eventId, p_id: id, p_expected_version: v });
  if (r.kind === "response") return r.response;
  const refused = refusal(r.data, "removed");
  if (refused) return refused;
  const row = publicRow(r.data.row);
  if (r.data.status !== "removed" || !row) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand." }, { status: 500, headers: NO_STORE });
  const wasPending = r.data.was === "pending";
  await logActivityAs(admin, eventId, auth.userId, "collaboratorRemove", `${wasPending ? "Revoked the invitation for" : "Removed"} ${row.invited_email} (${row.role})`);
  return NextResponse.json({ ok: true, removed: { id: row.id, status: wasPending ? "pending" : "accepted", scopesRemoved: typeof r.data.scopes_removed === "number" ? r.data.scopes_removed : 0 } }, { headers: NO_STORE });
}
