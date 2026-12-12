import "server-only";
import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can, type Grant, type Scope } from "@/lib/domain/capabilities";
import { capabilityForLiveAction, type LiveTarget } from "@/lib/domain/live-capabilities";
import { grantsFor, loadScopedGrants } from "@/lib/server/capabilities";

// Inventory KF-133 / KF-144 / KF-286: authorization for ONE live command, by capability at the right scope.
//   - the stored role is a preset (owner = everything; editor and viewer never run the show);
//   - a scoped grant (caller / controller on a show) adds capabilities only inside that show;
//   - an unreadable grants table means "no scoped grants", never extra ones.
// This answers "may this person issue this KIND of command to THIS show". It does not answer "do they hold the lease" or
// "is their screen current": runLiveAction checks those separately, and no role skips them.
export type LiveAuth = { userId: string; eventId: string; role: "owner" | "editor" | "viewer" };

export async function authorizeLiveCommand(eventId: string | null, action: string, showFor: () => Promise<string | null>): Promise<NextResponse | LiveAuth> {
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const capability = capabilityForLiveAction(action);
  const scoped = await loadScopedGrants(supabaseAdmin(), auth.eventId, auth.userId);
  const grants = grantsFor(auth.eventId, auth.role, scoped);
  const event: Scope = { kind: "event", id: auth.eventId };
  if (can(grants, capability, event)) return auth;
  // Not granted event-wide: a grant on THIS command's show may still allow it.
  let showId: string | null = null;
  if (scoped.some((g) => g.scope.kind === "show")) {
    try {
      showId = await showFor();
    } catch {
      showId = null; // cannot tell which show: fail closed
    }
  }
  if (showId && can(grants, capability, { kind: "show", id: showId }, [event])) return auth;
  return NextResponse.json({ ok: false, code: "capability_required", capability, error: "You don't have permission to do that to the live show." }, { status: 403 });
}

/** Read-only access to who holds the show and where it is (observers included): live.observe, event-wide or on any show. */
export async function authorizeLiveObserver(eventId: string | null): Promise<NextResponse | LiveAuth> {
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const scoped = await loadScopedGrants(supabaseAdmin(), auth.eventId, auth.userId);
  const grants = grantsFor(auth.eventId, auth.role, scoped);
  const event: Scope = { kind: "event", id: auth.eventId };
  if (can(grants, "live.observe", event) || scoped.some((g) => can(grants, "live.observe", g.scope, [event]))) return auth;
  return NextResponse.json({ ok: false, code: "capability_required", capability: "live.observe", error: "You don't have permission to see the live show." }, { status: 403 });
}


// ---- Two steps, so authorization can use the SAME snapshot the write is based on (Batch 2 R1, F1) ----------------------------------
// 1. authenticateLive: who is this, are they a member, what grants do they hold. Nothing about a show yet.
// 2. authorizeTargets: given the resources the command will actually change (resolved by the handler from the live row it is about to
//    write against), does every one of them allow this capability? All must; one denial denies the command. The handler then writes with a
//    compare-and-swap on that same row's version, so if the show moved in between, the write is refused instead of landing on a show
//    nobody authorized.
export interface LiveAccess extends LiveAuth {
  grants: Grant[];
}

export async function authenticateLive(eventId: string | null): Promise<NextResponse | LiveAccess> {
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const scoped = await loadScopedGrants(supabaseAdmin(), auth.eventId, auth.userId);
  return { ...auth, grants: grantsFor(auth.eventId, auth.role, scoped) };
}

export function authorizeTargets(access: LiveAccess, action: string, targets: LiveTarget[] | null): NextResponse | null {
  const capability = capabilityForLiveAction(action);
  const event: Scope = { kind: "event", id: access.eventId };
  const denied = () => NextResponse.json({ ok: false, code: "capability_required", capability, error: "You don't have permission to do that to the live show." }, { status: 403 });
  if (!targets || targets.length === 0) return denied(); // a target that cannot be resolved is never assumed allowed
  for (const t of targets) {
    const ok = t.kind === "event" ? can(access.grants, capability, event) : can(access.grants, capability, { kind: "show", id: t.id }, [event]);
    if (!ok) return denied();
  }
  return null;
}
