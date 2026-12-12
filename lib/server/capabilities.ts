import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireEventAccess, type EventRole } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can, ROLE_CAPABILITIES, type Capability, type Grant, type RolePreset, type Scope, type ScopeKind } from "@/lib/domain/capabilities";
import { notEnabled } from "./db-errors";

// Inventory KF-286. Capability checks for routes that ask "may this person do THIS", not "are they at least an editor".
//
// A member's grants are: their stored event role (owner/editor/viewer) as an event-scoped preset, plus any scoped grants
// in event_member_scopes (show or department scope, optionally narrowed). Scoped grants only ever ADD to what the stored
// role already allows inside their scope; nothing here can remove access the tier model gives, and a table that does not
// exist yet simply means "no scoped grants".
//
// Honest limit: the existing live and cue-editing routes still use the three tiers (requireEventAccess), mapped to
// capabilities in lib/domain/capabilities.ts. The narrower presets (caller, controller, observer, presenter) are defined
// and enforceable here, but the live command route does not consult them yet.

const SCOPE_KINDS: ScopeKind[] = ["organization", "event", "show", "department"];

/** The scoped grants of one person, with an UNREADABLE source kept apart from "none": a failed read is `readable: false` and must never be shown as "no additional rights". A database without the table has none by definition. */
export async function loadScopedGrantsChecked(client: SupabaseClient, eventId: string, userId: string): Promise<{ grants: Grant[]; readable: boolean }> {
  const { data, error } = await client.from("event_member_scopes").select("role_preset, scope_kind, scope_id, only_capabilities").eq("event_id", eventId).eq("user_id", userId);
  if (error) return { grants: [], readable: notEnabled(error) };
  const grants = ((data ?? []) as { role_preset: string; scope_kind: string; scope_id: string; only_capabilities: string[] | null }[])
    .filter((r) => r.role_preset in ROLE_CAPABILITIES && SCOPE_KINDS.includes(r.scope_kind as ScopeKind))
    .map((r) => ({ role: r.role_preset as RolePreset, scope: { kind: r.scope_kind as ScopeKind, id: r.scope_id }, ...(r.only_capabilities ? { only: r.only_capabilities as Capability[] } : {}) }));
  return { grants, readable: true };
}
export async function loadScopedGrants(client: SupabaseClient, eventId: string, userId: string): Promise<Grant[]> {
  return (await loadScopedGrantsChecked(client, eventId, userId)).grants; // no table (or unreadable): no scoped grants for enforcement, never extra ones
}

export function grantsFor(eventId: string, role: EventRole, scoped: Grant[]): Grant[] {
  return [{ role, scope: { kind: "event", id: eventId } }, ...scoped];
}

export type CapabilityAuth = { userId: string; eventId: string; role: EventRole; grants: Grant[] };

export async function requireCapability(eventId: string | null | undefined, capability: Capability, target?: Scope): Promise<NextResponse | CapabilityAuth> {
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const scoped = await loadScopedGrants(supabaseAdmin(), auth.eventId, auth.userId);
  const grants = grantsFor(auth.eventId, auth.role, scoped);
  const event: Scope = { kind: "event", id: auth.eventId };
  const where = target ?? event;
  // A narrower target is reached by a grant given at the event (its parent).
  if (!can(grants, capability, where, where === event ? [] : [event])) {
    return NextResponse.json({ ok: false, code: "capability_required", capability, error: "You don't have permission to do that." }, { status: 403 });
  }
  return { ...auth, grants };
}

export function listCapabilities(grants: Grant[], target: Scope, ancestors: Scope[] = []): Capability[] {
  const all = new Set<Capability>();
  for (const g of grants) for (const c of ROLE_CAPABILITIES[g.role]) if (can(grants, c, target, ancestors)) all.add(c);
  return [...all].sort();
}

export { notEnabled };
