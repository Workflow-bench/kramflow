import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { can } from "@/lib/domain/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { KIND_IDS, KINDS, isKind, type Kind } from "@/lib/domain/ops-records";
import { createGuard, prepareCreate } from "@/lib/server/ops-rules";
import { createRecord, listRecords } from "@/lib/server/ops-records";
import { writeResponse } from "@/lib/server/ops-records-http";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// GET ?kind=&scopeKind=&scopeId= : the records this person may see (per-kind visibility is applied on the server).
// POST {kind, scope?, data, id?} : create one; the capability required is the kind's own. A repeated id is a replay ONLY when it carries the same payload from the same person; a different payload under a used id is a 409 id_conflict.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "plan.read");
  if (auth instanceof NextResponse) return auth;
  const u = new URL(request.url).searchParams;
  const kind = u.get("kind");
  if (kind && !isKind(kind)) return NextResponse.json({ ok: false, error: "Unknown kind." }, { status: 400 });
  const manager = can(auth.grants, "requirements.manage", { kind: "event", id: auth.eventId });
  const r = await listRecords(supabaseAdmin(), auth.eventId, { userId: auth.userId, manager }, { kind: (kind as Kind | null) ?? undefined, scopeKind: u.get("scopeKind") ?? undefined, scopeId: u.get("scopeId") ?? undefined });
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, records: [] });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read records." }, { status: 503 });
  // `writable` is what this person may CREATE, change or remove (each kind's own write capability, the same test POST and PATCH apply); `planEdit` is what Apply-to-cue needs. The screen only explains and hides: the server still decides every write.
  const event = { kind: "event" as const, id: auth.eventId };
  const writable = KIND_IDS.filter((k) => !(KINDS[k] as { systemOnly?: boolean }).systemOnly && can(auth.grants, KINDS[k].write, event));
  return NextResponse.json({ ok: true, enabled: true, records: r.records, viewer: { userId: auth.userId, manager, writable, planEdit: can(auth.grants, "plan.edit", event) } });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const body = (await request.json().catch(() => null)) as { kind?: unknown; scope?: { kind?: unknown; id?: unknown } | null; data?: unknown; id?: unknown } | null;
  if (!body || !isKind(body.kind)) return NextResponse.json({ ok: false, error: "Choose what kind of record this is." }, { status: 400 });
  if ((KINDS[body.kind] as { systemOnly?: boolean }).systemOnly) return NextResponse.json({ ok: false, error: "That record is created by the system, not from here." }, { status: 400 });
  const auth = await requireCapability(eventId, KINDS[body.kind].write);
  if (auth instanceof NextResponse) return auth;
  const scope = body.scope && typeof body.scope.kind === "string" && typeof body.scope.id === "string" && body.scope.id ? { kind: body.scope.kind, id: body.scope.id.slice(0, 80) } : null;
  if (scope && !["event", "show", "section", "cue", "department"].includes(scope.kind)) return NextResponse.json({ ok: false, error: "Unknown scope." }, { status: 400 });
  const db = supabaseAdmin();
  const name = await getUserDisplayName(db, auth.userId);
  const id = typeof body.id === "string" && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id.toLowerCase() : undefined;
  const why = body.data && typeof body.data === "object" ? await createGuard(db, auth.eventId, body.kind, body.data as Record<string, unknown>) : null;
  if (why) return writeResponse({ kind: "refused", reason: why });
  const prepared = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? await prepareCreate(db, auth.eventId, body.kind, body.data as Record<string, unknown>) : { ok: true as const, data: body.data as Record<string, unknown> };
  if (!prepared.ok) return writeResponse({ kind: "refused", reason: prepared.reason });
  const r = await createRecord(db, { eventId: auth.eventId, kind: body.kind, scope, data: prepared.data, userId: auth.userId, userName: name, id });
  if (r.kind === "ok" && !r.replayed) await appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: r.record.id, action: `${body.kind}.create`, actorId: auth.userId, actorName: name, summary: `Added ${KINDS[body.kind].label.toLowerCase()}` });
  return writeResponse(r, 201);
}
