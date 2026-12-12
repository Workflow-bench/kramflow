import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { canSee } from "@/lib/domain/ops-records";
import { createRecord } from "@/lib/server/ops-records";
import { writeResponse } from "@/lib/server/ops-records-http";
import { getUserDisplayName } from "@/lib/server/user-display-name";

import { createHash } from "crypto";
const ackId = (docId: string, version: string, userId: string) => { const h = createHash("sha256").update(`ack:${docId}:${version}:${userId}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// POST : the signed-in person says they have seen THIS version of an approved technical document (KF-233). One acknowledgement per person per version; a repeat
// returns the first. A newer version needs a new acknowledgement. Someone who cannot see the document cannot acknowledge it (and is told it does not exist).
export async function POST(_req: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await requireCapability(eventId, "ack.give");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const d = await db.from("ops_records").select("*").eq("id", id).eq("event_id", auth.eventId).eq("kind", "tech_doc").is("removed_at", null).maybeSingle();
  if (d.error) return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was recorded." }, { status: 500 });
  const doc = d.data as { state: string; created_by: string | null; data: Record<string, unknown> } | null;
  if (!doc || !canSee({ kind: "tech_doc", state: doc.state, createdBy: doc.created_by, data: doc.data }, { userId: auth.userId, manager: auth.grants.some((g) => g.role === "owner" || g.role === "editor") })) return writeResponse({ kind: "not_found" });
  if (doc.state !== "approved") return NextResponse.json({ ok: false, code: "illegal_move", error: `It is ${doc.state}, not an approved version to acknowledge.` }, { status: 409 });
  const have = await db.from("ops_records").select("id, data").eq("event_id", auth.eventId).eq("kind", "doc_ack").is("removed_at", null);
  if (have.error) return NextResponse.json({ ok: false, error: "Couldn't check earlier acknowledgements. Nothing was recorded." }, { status: 500 });
  const dup = ((have.data ?? []) as { id: string; data: Record<string, unknown> }[]).find((r) => r.data.docId === id && r.data.userId === auth.userId && r.data.version === doc.data.version);
  if (dup) return NextResponse.json({ ok: true, replayed: true, id: dup.id });
  const name = await getUserDisplayName(db, auth.userId);
  // The id is derived from (document, version, person), so two simultaneous acknowledgements are the SAME record: the second is a replay, not a duplicate. The person is always the
  // signed-in one; nothing in the request body can name another.
  const r = await createRecord(db, { eventId: auth.eventId, kind: "doc_ack", id: ackId(id, String(doc.data.version), auth.userId), data: { docId: id, version: doc.data.version, userId: auth.userId, label: name }, userId: auth.userId, userName: name });
  return writeResponse(r, r.kind === "ok" && r.replayed ? 200 : 201);
}
