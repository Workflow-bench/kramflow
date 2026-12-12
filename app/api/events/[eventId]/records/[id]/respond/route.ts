import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { updateRecord } from "@/lib/server/ops-records";
import { writeResponse } from "@/lib/server/ops-records-http";
import { moveGuard } from "@/lib/server/ops-rules";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// POST {version, response: "accepted" | "declined" | "read"} : the person an offer or notification is addressed to answers it (read = marks a notification as read by them). Only that account, only while the offer is open.
// Accepting is checked against the reply-by time and the seats left; the write is conditional on the version, so two quick acceptances cannot both take the last seat.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const body = (await request.json().catch(() => null)) as { version?: unknown; response?: unknown } | null;
  if (!body || typeof body.version !== "number" || (body.response !== "accepted" && body.response !== "declined" && body.response !== "read")) return NextResponse.json({ ok: false, error: "Send the version and your answer." }, { status: 400 });
  const auth = await requireCapability(eventId, "ack.give");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const { data } = await db.from("ops_records").select("kind, data").eq("id", id).eq("event_id", auth.eventId).is("removed_at", null).maybeSingle();
  const rec = data as { kind?: string; data?: Record<string, unknown> } | null;
  // Not theirs, or not an offer: the same "not available" as a record that does not exist.
  const okKind = rec && ((rec.kind === "assignment_offer" && body.response !== "read") || (rec.kind === "notification" && body.response === "read"));
  if (!rec || !okKind || rec.data?.userId !== auth.userId) return writeResponse({ kind: "not_found" });
  const r = await updateRecord(db, { eventId: auth.eventId, id, version: body.version, moveTo: body.response, reason: body.response === "declined" ? "Declined by the person offered" : undefined, userId: auth.userId, viewer: { userId: auth.userId, manager: false }, via: "command", guard: moveGuard(db, auth.eventId, body.response, Date.now(), auth.userId) });
  if (r.kind === "ok") await appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: id, action: `${rec.kind}.${body.response}`, actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: `Offer ${body.response} by the person offered` });
  return writeResponse(r);
}
