// Ordering controller for auth state. The provider feeds it Supabase events, the initial
// getSession result, and sign-out outcomes. It owns the sequence rules, so a stale response
// cannot undo a newer event, and nothing is applied after dispose (unmount).
import { authEventEffect, lockEffect } from "./auth-events";
import type { AuthChangeEvent } from "@supabase/supabase-js";

export type AuthStatus = "checking" | "locked" | "unlocked";

export interface IdentityControllerDeps {
  getIdentity: () => string | null | undefined;
  setIdentity: (id: string | null) => void;
  resetRuns: () => void;
  setStatus: (s: AuthStatus) => void;
}

type SessionLike = { user?: { id?: string } | null; access_token?: string } | null;
/** A held claim on the signed-in owner at the moment something was sent. It is valid only while that SAME session of that SAME account is the owner of this controller (see `capture` / `isCurrent`). */
export interface OwnerToken { readonly gen: number }

export interface IdentityController {
  /** Who owns this browser right now, as a token. Take it when a sign-out request is DISPATCHED; ask `isCurrent` before applying anything after an await. */
  capture(): OwnerToken;
  /** True only if no other session, account, sign-out or unmount has taken over since `capture`. An old result must not clear caches, change identity or navigate for a newer owner. */
  isCurrent(t: OwnerToken): boolean;
  onEvent(event: AuthChangeEvent, session: SessionLike): void;
  // Start the initial getSession. The returned function applies its result only if no newer
  // auth event and no dispose happened in between.
  beginHydrate(): (result: { data: { session: SessionLike } }) => void;
  /** Apply a CONFIRMED sign-out, but only for the owner that sent it. A stale token (another owner took over) applies nothing and returns false. */
  signOut(serverConfirmed: boolean, owner?: OwnerToken): boolean;
  dispose(): void;
}

// One signed-in SESSION, as far as the browser can tell: the account plus the session id inside the access token when it is a readable token, else the token text. A refresh keeps the session id; a new sign-in does not.
function sessionKey(session: SessionLike): string | null {
  const id = session?.user?.id;
  if (!id) return null;
  const t = session?.access_token;
  let sid = "";
  if (typeof t === "string" && t) {
    try { const claims = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { session_id?: unknown }; sid = typeof claims.session_id === "string" ? claims.session_id : t; } catch { sid = t; }
  }
  return `${id}|${sid}`;
}

export function createIdentityController(deps: IdentityControllerDeps): IdentityController {
  let seq = 0;
  let disposed = false;
  let ownerGen = 0; // advances whenever the owning session or account changes, a confirmed sign-out applies, or the controller is disposed
  let ownerKey: string | null = null;
  const track = (session: SessionLike) => { const k = sessionKey(session); if (k !== ownerKey) { ownerKey = k; ownerGen += 1; } };
  const apply = (event: AuthChangeEvent, session: SessionLike) => {
    track(session);
    const incoming = session?.user?.id ?? null;
    const effect = authEventEffect(event, deps.getIdentity(), incoming);
    if (effect.clearRuns) deps.resetRuns();
    deps.setIdentity(effect.identity);
    deps.setStatus(session ? "unlocked" : "locked");
  };
  return {
    capture: () => ({ gen: ownerGen }),
    isCurrent: (t) => !disposed && t.gen === ownerGen,
    onEvent(event, session) {
      seq += 1;
      if (disposed) return;
      apply(event, session);
    },
    beginHydrate() {
      const mine = seq;
      return (result) => {
        if (disposed || seq !== mine) return; // a newer event or unmount won
        apply("INITIAL_SESSION", result.data.session);
      };
    },
    signOut(serverConfirmed, owner) {
      if (disposed) return false;
      if (owner && owner.gen !== ownerGen) return false; // a former owner's answer
      // A sign-out the server did not confirm applies nothing, so it must not invalidate a
      // pending hydration either (CD-F2). Only an applied change advances the sequence.
      const effect = lockEffect(serverConfirmed);
      if (!effect) return false;
      seq += 1;
      ownerKey = null; ownerGen += 1;
      if (effect.clearRuns) deps.resetRuns();
      deps.setIdentity(effect.identity);
      deps.setStatus("locked");
      return true;
    },
    dispose() {
      disposed = true;
      ownerGen += 1;
    },
  };
}
