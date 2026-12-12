import { NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/server/require-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { validateAccountDefaults } from "@/lib/domain/event-settings";
import { parseAccountDefaultsValue, type AccountDefaultsWire } from "@/lib/domain/defaults-contract";
import { isValidTimezone } from "@/lib/domain/model";

// GET/PUT : the signed-in person's account defaults (KF-023). `timezone` is inherited live by any of their events that has none; `timeFormat` is copied into events
// they create (never rewritten in existing ones). Never another person's, and an event's own choice always wins.
//
// Contract (Settings 02): every answer carries BOTH keys, null meaning "no default", and the row's version (0 = no row yet). A write must say which version it was made from
// (`expected_version`) and is ONE atomic statement on it: the first row is an INSERT that the primary key serialises (a concurrent creator gets a conflict, never a silent
// overwrite), later rows are an UPDATE ... WHERE version = expected. A stale baseline is a 409 with the stored values and writes nothing.
const NO_STORE = { "Cache-Control": "no-store" };
const norm = (raw: unknown): AccountDefaultsWire => {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const tz = typeof o.timezone === "string" && isValidTimezone(o.timezone) ? o.timezone : null;
  const tf = o.timeFormat === "12h" || o.timeFormat === "24h" ? o.timeFormat : null;
  return parseAccountDefaultsValue({ timezone: tz, timeFormat: tf }) as AccountDefaultsWire;
};
type Row = { defaults?: unknown; version?: number } | null;
const stored = (row: Row) => ({ defaults: norm(row?.defaults), version: typeof row?.version === "number" ? row.version : 0 });

export async function GET() {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().from("account_defaults").select("defaults, version").eq("owner_user_id", auth.user.id).maybeSingle();
  if (error) return notEnabled(error) ? NextResponse.json({ ok: true, enabled: false }, { headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't read your defaults." }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled: true, ...stored(data as Row) }, { headers: NO_STORE });
}

export async function PUT(request: Request) {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "Send the defaults as an object." }, { status: 400, headers: NO_STORE });
  const { expected_version: expected, ...rest } = body;
  const v = validateAccountDefaults(rest);
  if (!v.ok) return NextResponse.json({ ok: false, error: v.error }, { status: 400, headers: NO_STORE });
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 0) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which version of your defaults this change was made from. Nothing was saved." }, { status: 400, headers: NO_STORE });
  const db = supabaseAdmin();
  const cur = await db.from("account_defaults").select("defaults, version").eq("owner_user_id", auth.user.id).maybeSingle();
  if (cur.error) return notEnabled(cur.error) ? NextResponse.json({ ok: false, code: "disabled", error: "Account defaults aren't enabled on this database yet." }, { status: 501, headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't read your defaults. Nothing changed." }, { status: 503, headers: NO_STORE });
  const row = cur.data as Row;
  const conflict = async () => {
    const now = await db.from("account_defaults").select("defaults, version").eq("owner_user_id", auth.user.id).maybeSingle();
    if (now.error) return NextResponse.json({ ok: false, error: "Couldn't confirm your current defaults. Nothing was saved." }, { status: 503, headers: NO_STORE });
    return NextResponse.json({ ok: false, code: "defaults_conflict", error: "Your account defaults were changed somewhere else since you opened them. Nothing was saved.", current: stored(now.data as Row) }, { status: 409, headers: NO_STORE });
  };
  if (stored(row).version !== expected || (!row && expected !== 0)) return conflict();
  const merged = { ...norm(row?.defaults), ...v.value };
  const next = expected + 1;
  const now = new Date().toISOString();
  if (!row) {
    // The first row: the primary key makes concurrent creators exclusive.
    const ins = await db.from("account_defaults").insert({ owner_user_id: auth.user.id, defaults: merged, version: next, updated_at: now }).select("defaults, version");
    if (ins.error) {
      if (ins.error.code === "23505") return conflict();
      return notEnabled(ins.error) ? NextResponse.json({ ok: false, code: "disabled", error: "Account defaults aren't enabled on this database yet." }, { status: 501, headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't save. Nothing changed." }, { status: 500, headers: NO_STORE });
    }
    return NextResponse.json({ ok: true, ...stored((ins.data as Row[] | null)?.[0] ?? { defaults: merged, version: next }) }, { headers: NO_STORE });
  }
  const upd = await db.from("account_defaults").update({ defaults: merged, version: next, updated_at: now }).eq("owner_user_id", auth.user.id).eq("version", expected).select("defaults, version");
  if (upd.error) return NextResponse.json({ ok: false, error: "Couldn't save. Nothing changed." }, { status: 500, headers: NO_STORE });
  if (!upd.data || upd.data.length === 0) return conflict();
  return NextResponse.json({ ok: true, ...stored((upd.data as Row[])[0]) }, { headers: NO_STORE });
}
