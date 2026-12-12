import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { notEnabled } from "@/lib/server/db-errors";
import { callMembership, NO_STORE as NS } from "@/lib/server/collaborator-membership";
import { CAPABILITIES, ROLE_CAPABILITIES } from "@/lib/domain/capabilities";

// Inventory KF-286: scoped capability grants (show / department scope, optionally narrowed). Managing them is the owner's
// (members.manage). Grants only ADD capability inside their scope; they never reduce what a stored role has.
const PRESETS = ["observer", "caller", "controller", "presenter", "editor", "viewer", "specialist"] as const;
const KINDS = ["organization", "event", "show", "department"] as const;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_r: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "members.manage");
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await supabaseAdmin().from("event_member_scopes").select("id, user_id, role_preset, scope_kind, scope_id, only_capabilities, created_at").eq("event_id", auth.eventId).order("created_at", { ascending: true });
  if (error) return notEnabled(error) ? NextResponse.json({ ok: true, enabled: false, grants: [] }, { headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500, headers: NO_STORE });
  // What a grant can be given AT (Settings 04): this event, its shows (sessions) and the departments its requirements name. An organization scope is not supported by any model in the product, so it is not offered.
  const db = supabaseAdmin();
  const sh = await db.from("sessions").select("id, day_label, session_label").eq("event_id", auth.eventId).order("sort_order", { ascending: true });
  const dp = await db.from("requirements").select("department").eq("event_id", auth.eventId).is("removed_at", null);
  const shows = sh.error ? null : (sh.data ?? []).map((x) => ({ id: x.id as string, label: [x.day_label, x.session_label].filter(Boolean).join(" · ") || (x.id as string) }));
  const departments = dp.error ? null : [...new Set((dp.data ?? []).map((x) => x.department as string | null).filter((d): d is string => !!d))].sort();
  return NextResponse.json({ ok: true, enabled: true, grants: data, targets: { shows, departments } }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "members.manage");
  if (auth instanceof NextResponse) return auth;
  let b: { userId?: unknown; rolePreset?: unknown; scopeKind?: unknown; scopeId?: unknown; only?: unknown } = {};
  try {
    b = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const preset = PRESETS.find((p) => p === b.rolePreset);
  const kind = KINDS.find((k) => k === b.scopeKind);
  if (!preset || !kind || typeof b.userId !== "string" || typeof b.scopeId !== "string" || b.scopeId.trim() === "" || b.scopeId.length > 200) {
    return NextResponse.json({ ok: false, error: "userId, rolePreset, scopeKind and scopeId are required." }, { status: 400 });
  }
  // Optional narrowing: null/absent = the FULL preset; a list = exactly those abilities. A list is never silently trimmed or widened: an ability the preset does not have is refused, and an EMPTY list (a grant that gives
  // nothing) is refused with its reason. The list is stored sorted without repeats so two requests for the same set are the same request.
  let only: string[] | null = null;
  if (b.only !== undefined && b.only !== null) {
    if (!Array.isArray(b.only) || b.only.some((c) => typeof c !== "string" || !(CAPABILITIES as readonly string[]).includes(c))) return NextResponse.json({ ok: false, code: "bad_only", error: "only must list known capabilities." }, { status: 400, headers: NS });
    const allowed = ROLE_CAPABILITIES[preset] as readonly string[];
    const outside = (b.only as string[]).filter((c) => !allowed.includes(c));
    if (outside.length) return NextResponse.json({ ok: false, code: "not_in_role", error: `These abilities don't belong to the ${preset} role: ${outside.join(", ")}. Nothing was granted.` }, { status: 400, headers: NS });
    only = [...new Set(b.only as string[])].sort();
    if (only.length === 0) return NextResponse.json({ ok: false, code: "empty_narrowing", error: "A grant with no abilities would give nothing. Choose at least one ability, or grant the full role. Nothing was granted." }, { status: 400, headers: NS });
  }
  const supabase = supabaseAdmin();
  // The person must already be an ACCEPTED member (never the owner), and the target must exist in THIS event. Both are decided inside the database under a lock on the member's row, so a removal at the same moment
  // cannot leave a grant behind. The organization scope is not supported by any model in the product and is refused.
  const r = await callMembership(supabase, "collab_grant_scope", { p_event_id: auth.eventId, p_user_id: b.userId, p_preset: preset, p_kind: kind, p_scope_id: b.scopeId.trim(), p_only: only, p_by: auth.userId });
  if (r.kind === "response") return r.response;
  const st = r.data.status;
  const refuse = (status: number, code: string, error: string) => NextResponse.json({ ok: false, code, error }, { status, headers: NS });
  if (st === "not_member") return refuse(404, "not_member", "That person isn't a member of this event.");
  if (st === "owner") return refuse(409, "owner", "The event owner already has every ability. Nothing was granted.");
  if (st === "unsupported_scope") return refuse(400, "unsupported_scope", "Organization-wide grants aren't supported. Nothing was granted.");
  if (st === "bad_target") return refuse(409, "bad_target", "That show or department isn't part of this event. Nothing was granted.");
  if (st === "target_unverifiable") return refuse(409, "target_unverifiable", "Departments can't be checked on this database, so nothing was granted.");
  if (st === "disabled") return refuse(501, "disabled", "Scoped permissions aren't switched on for this database yet. Nothing was granted.");
  // The database echoes the abilities AS STORED. A grant with a different narrowing at the same place is a CONFLICT, never "the same grant": nothing is widened, replaced or claimed.
  const storedOnly = r.data.only;
  const storedOk = storedOnly === null || (Array.isArray(storedOnly) && storedOnly.every((c) => typeof c === "string"));
  if ((st === "exists" || st === "granted" || st === "conflict") && (!storedOk || typeof r.data.id !== "string")) return refuse(500, "unconfirmed", "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand.");
  const grant = { id: r.data.id as string, userId: b.userId, rolePreset: preset, scopeKind: kind, scopeId: b.scopeId.trim(), only: storedOnly as string[] | null };
  if (st === "conflict") return NextResponse.json({ ok: false, code: "grant_conflict", error: "That person already has this role at this place with different abilities. Nothing was changed. Remove the existing grant first if you want to replace it.", current: grant }, { status: 409, headers: NS });
  if (st === "exists") return NextResponse.json({ ok: true, replayed: true, grant }, { headers: NS });
  if (st !== "granted") return refuse(500, "unconfirmed", "Something went wrong. Nothing was confirmed. Refresh the list to see where things stand.");
  await logActivityAs(supabase, auth.eventId, auth.userId, "permissionGrant", `Granted ${preset} on ${kind} ${b.scopeId.trim()}${only ? ` (limited to ${only.length} abilit${only.length === 1 ? "y" : "ies"})` : ""}`);
  return NextResponse.json({ ok: true, grant }, { status: 201, headers: NS });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "members.manage");
  if (auth instanceof NextResponse) return auth;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id is required." }, { status: 400 });
  const supabase = supabaseAdmin();
  const { data, error } = await supabase.from("event_member_scopes").delete().eq("id", id).eq("event_id", auth.eventId).select("id, role_preset, scope_kind, scope_id");
  if (error) return notEnabled(error) ? NextResponse.json({ ok: false, code: "disabled", error: "Scoped permissions aren't switched on yet." }, { status: 501 }) : NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!data?.length) return NextResponse.json({ ok: false, error: "That grant doesn't exist." }, { status: 404 });
  await logActivityAs(supabase, auth.eventId, auth.userId, "permissionRevoke", `Revoked ${data[0].role_preset} on ${data[0].scope_kind} ${data[0].scope_id}`);
  return NextResponse.json({ ok: true });
}
