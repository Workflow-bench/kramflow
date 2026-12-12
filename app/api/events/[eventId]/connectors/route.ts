import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { validateFeedSetup } from "@/lib/integrations/feed-adapter";
import { listBindingsChecked, resolveTarget, TARGET_MESSAGE } from "@/lib/server/connector-bindings";
import { listConnectors, SETUP_TEST_MAX_AGE_SECONDS } from "@/lib/server/connectors";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// GET : the configured sources (active and archived), their health and the destinations an administrator installed for THIS event, with an explicit availability (a failed lookup is not "none installed").
// POST {id, label, config} : save one PAUSED, under a stable client id (the same id with the same content is a replay and adds nothing; the same id with anything else is a conflict).
// PATCH {id, revision, action: update | enable | disable | archive | restore, label?, config?} : every change names the revision it was made from and is ONE conditional change in the database.
// integrations.manage only. Today that capability belongs to the event owner preset alone (lib/domain/capabilities.ts); no narrower preset has it and nothing here widens it.
const NO_STORE = { "Cache-Control": "no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const disabled = () => NextResponse.json({ ok: false, code: "disabled", error: "Connections aren't enabled on this database yet." }, { status: 501, headers: NO_STORE });
const stored = (r: Record<string, unknown>) => ({ id: r.id, revision: r.revision, enabled: r.enabled, archived: r.archived ?? false, label: r.label, config: r.config });

export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const now = Date.now();
  const r = await listConnectors(db, auth.eventId, now);
  if (!r.enabled) return NextResponse.json({ ok: true, enabled: false, connectors: [], generatedAt: new Date(now).toISOString() }, { headers: NO_STORE });
  if (!r.ok) return NextResponse.json({ ok: false, error: "Couldn't read the connections. That is not 'healthy'." }, { status: 503, headers: NO_STORE });
  const dest = await listBindingsChecked(db, auth.eventId);
  return NextResponse.json({ ok: true, enabled: true, connectors: r.connectors, destinations: dest.ok ? { availability: dest.items.length ? "ok" : "none", items: dest.items } : { availability: "unavailable", items: [] }, generatedAt: new Date(now).toISOString() }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as { id?: unknown; label?: unknown; config?: unknown } | null;
  if (typeof b?.id !== "string" || !UUID.test(b.id)) return NextResponse.json({ ok: false, error: "Say which connection this is (a stable id). Nothing was saved." }, { status: 400, headers: NO_STORE });
  const label = typeof b?.label === "string" && b.label.trim() && [...b.label.trim()].length <= 80 ? b.label.trim() : null;
  if (!label) return NextResponse.json({ ok: false, error: "Give the connection a name of up to 80 characters.", errors: { label: "Give the connection a name of up to 80 characters." } }, { status: 400, headers: NO_STORE });
  const v = validateFeedSetup(b?.config);
  if (!v.ok) return NextResponse.json({ ok: false, error: "Check the setup.", errors: v.errors }, { status: 400, headers: NO_STORE });
  const db = supabaseAdmin();
  const t = await resolveTarget(db, auth.eventId, v.value);
  if (!t.ok) return NextResponse.json({ ok: false, code: t.code, error: TARGET_MESSAGE[t.code] }, { status: t.disabled ? 501 : t.code === "destinations_unavailable" ? 503 : 409, headers: NO_STORE });
  const res = await db.rpc("connector_create", { p_id: b.id, p_event: auth.eventId, p_label: label, p_config: v.value, p_user: auth.userId });
  if (res.error) return notEnabled(res.error) ? disabled() : NextResponse.json({ ok: false, error: "Couldn't save. Nothing is known to have changed." }, { status: 500, headers: NO_STORE });
  const d = (res.data ?? {}) as Record<string, unknown>;
  if (d.status === "conflict") return NextResponse.json({ ok: false, code: "id_in_use", error: "That connection id already holds something different. Nothing was changed." }, { status: 409, headers: NO_STORE });
  if (d.status !== "created" && d.status !== "replayed") return NextResponse.json({ ok: false, error: "The database did not confirm the save." }, { status: 502, headers: NO_STORE });
  if (d.status === "created") await appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: b.id, action: "connector.create", actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: `Added connection “${label}” (paused)` });
  return NextResponse.json({ ok: true, replayed: d.status === "replayed", ...stored(d) }, { status: d.status === "created" ? 201 : 200, headers: NO_STORE });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as { id?: unknown; revision?: unknown; action?: unknown; label?: unknown; config?: unknown } | null;
  const actions = ["update", "enable", "disable", "archive", "restore"];
  if (!b || typeof b.id !== "string" || !UUID.test(b.id) || typeof b.action !== "string" || !actions.includes(b.action)) return NextResponse.json({ ok: false, error: "Say which connection and what to do." }, { status: 400, headers: NO_STORE });
  if (!Number.isInteger(b.revision) || (b.revision as number) < 1) return NextResponse.json({ ok: false, error: "Say which version of the connection this change was made from. Nothing was changed." }, { status: 400, headers: NO_STORE });
  const rev = b.revision as number;
  const db = supabaseAdmin();
  const actorName = await getUserDisplayName(db, auth.userId);
  const log = (action: string, summary: string) => appendHistory(db, { eventId: auth.eventId, kind: "record", objectId: b.id as string, action, actorId: auth.userId, actorName, summary });
  let res;
  if (b.action === "update") {
    const label = typeof b.label === "string" && b.label.trim() && [...b.label.trim()].length <= 80 ? b.label.trim() : null;
    if (!label) return NextResponse.json({ ok: false, error: "Give the connection a name of up to 80 characters.", errors: { label: "Give the connection a name of up to 80 characters." } }, { status: 400, headers: NO_STORE });
    const v = validateFeedSetup(b.config);
    if (!v.ok) return NextResponse.json({ ok: false, error: "Check the setup.", errors: v.errors }, { status: 400, headers: NO_STORE });
    const t = await resolveTarget(db, auth.eventId, v.value);
    if (!t.ok) return NextResponse.json({ ok: false, code: t.code, error: TARGET_MESSAGE[t.code] }, { status: t.disabled ? 501 : t.code === "destinations_unavailable" ? 503 : 409, headers: NO_STORE });
    res = await db.rpc("connector_update", { p_id: b.id, p_event: auth.eventId, p_expected_revision: rev, p_label: label, p_config: v.value });
  } else if (b.action === "enable" || b.action === "disable") {
    if (b.action === "enable") {
      const c = await db.from("integration_connectors").select("config").eq("id", b.id).eq("event_id", auth.eventId).maybeSingle();
      if (c.error) return NextResponse.json({ ok: false, error: "Couldn't read the connection. Nothing was changed." }, { status: 503, headers: NO_STORE });
      const v = validateFeedSetup((c.data as { config?: unknown } | null)?.config);
      if (c.data && v.ok) { const t = await resolveTarget(db, auth.eventId, v.value); if (!t.ok) return NextResponse.json({ ok: false, code: t.code, error: TARGET_MESSAGE[t.code] }, { status: t.disabled ? 501 : t.code === "destinations_unavailable" ? 503 : 409, headers: NO_STORE }); }
    }
    res = await db.rpc("connector_set_enabled", { p_id: b.id, p_event: auth.eventId, p_expected_revision: rev, p_enabled: b.action === "enable", p_max_test_age_seconds: SETUP_TEST_MAX_AGE_SECONDS });
  } else {
    res = await db.rpc("connector_set_archived", { p_id: b.id, p_event: auth.eventId, p_expected_revision: rev, p_archived: b.action === "archive", p_user: auth.userId });
  }
  if (res.error) return notEnabled(res.error) ? disabled() : NextResponse.json({ ok: false, error: "Couldn't change it. Nothing is known to have changed." }, { status: 500, headers: NO_STORE });
  const d = (res.data ?? {}) as Record<string, unknown>;
  if (d.status === "not_found") return NextResponse.json({ ok: false, code: "connector_not_found", error: "That connection isn't part of this event." }, { status: 404, headers: NO_STORE });
  if (d.status === "stale") return NextResponse.json({ ok: false, code: "connector_stale", error: "This connection was changed somewhere else since you opened it. Nothing was changed.", current: d.current }, { status: 409, headers: NO_STORE });
  if (d.status === "archived") return NextResponse.json({ ok: false, code: "archived", error: "It is archived. Restore it first." }, { status: 409, headers: NO_STORE });
  if (d.status === "needs_test") return NextResponse.json({ ok: false, code: "needs_test", error: "Turn it on after a successful test of this exact setup: use Test connection first. Nothing was changed." }, { status: 409, headers: NO_STORE });
  if (d.status === "no_change") return NextResponse.json({ ok: true, noChange: true, id: b.id, revision: d.revision, archived: d.archived, enabled: false }, { headers: NO_STORE });
  if (d.status !== "updated") return NextResponse.json({ ok: false, error: "The database did not confirm the change." }, { status: 502, headers: NO_STORE });
  const summary: Record<string, string> = { update: "Changed the connection's name or setup", enable: "Turned on connection", disable: "Paused connection", archive: "Archived connection (copied records are kept)", restore: "Restored connection (paused)" };
  await log(`connector.${b.action}`, summary[b.action as string]);
  return NextResponse.json({ ok: true, id: d.id, revision: d.revision, enabled: d.enabled, archived: d.archived ?? (b.action === "archive" ? true : false), pausedByChange: d.paused_by_change === true, ...(b.action === "update" ? { label: d.label, config: d.config } : {}) }, { headers: NO_STORE });
}
