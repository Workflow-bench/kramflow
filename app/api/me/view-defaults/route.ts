import { NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/server/require-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { normalizePrefs } from "@/lib/plan-view";

// KF-072: the ACCOUNT-level default for how the Plan grid looks for this person. Under it sit this browser's own choices (which win, and are
// temporary); above it only the built-in default. It is the signed-in person's own record: nobody else reads or writes it, and it never touches an event.
const NO_STORE = { "Cache-Control": "no-store" };
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: NO_STORE });
type Row = { plan_view?: unknown; version?: number };

export async function GET() {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().from("user_view_defaults").select("plan_view, version").eq("user_id", auth.user.id).maybeSingle();
  if (error) return notEnabled(error) ? json({ ok: true, enabled: false, planView: null }) : json({ ok: false, error: "Couldn't read your defaults." }, 503);
  const row = data as Row | null;
  const has = row && row.plan_view && typeof row.plan_view === "object" && Object.keys(row.plan_view).length > 0;
  return json({ ok: true, enabled: true, planView: has ? normalizePrefs(row!.plan_view) : null, version: row?.version ?? 0 });
}

export async function PUT(request: Request) {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }
  const prefs = normalizePrefs((body as { planView?: unknown } | null)?.planView); // whatever was sent is made valid; it is never stored raw
  const client = supabaseAdmin();
  const prior = await client.from("user_view_defaults").select("version").eq("user_id", auth.user.id).maybeSingle();
  if (prior.error) return notEnabled(prior.error) ? json({ ok: false, code: "disabled", error: "Account defaults aren't enabled on this database yet. This browser keeps your choice." }, 501) : json({ ok: false, error: "Something went wrong. Try again." }, 500);
  const version = ((prior.data as Row | null)?.version ?? 0) + 1;
  const up = await client.from("user_view_defaults").upsert({ user_id: auth.user.id, plan_view: prefs, version, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (up.error) return json({ ok: false, error: "Something went wrong. Try again." }, 500);
  return json({ ok: true, planView: prefs, version });
}

export async function DELETE() {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) return auth;
  const del = await supabaseAdmin().from("user_view_defaults").delete().eq("user_id", auth.user.id);
  if (del.error) return notEnabled(del.error) ? json({ ok: false, code: "disabled", error: "Account defaults aren't enabled on this database yet." }, 501) : json({ ok: false, error: "Something went wrong. Try again." }, 500);
  return json({ ok: true });
}
