"use client";
import { clearReadinessCaches } from "@/lib/use-readiness";
import { trace } from "@/lib/auth/trace";
import { requestSignOut, requestSignOutEverywhere, type EverywhereOutcome } from "@/lib/auth/sign-out";
import { getRawSessionUserId, setSessionUserId } from "@/lib/auth/session-identity";
import { createIdentityController, type AuthStatus, type IdentityController } from "@/lib/auth/identity-controller";
import { resetRehearsalRuns } from "@/components/rehearsal/persisted-run";
import { leaveToStart } from "@/lib/auth/navigate";
import { useSignOutQuestion, type SignOutAnswer } from "@/components/auth/sign-out-question";
import { discardLocalWork } from "@/lib/private-drafts";
import { beginSignOutDiscard } from "@/lib/auth/sign-out-pending";
import { rememberIncompleteDiscard } from "@/lib/auth/discard-notice";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { supabaseBrowser, refreshRealtimeAuth } from "@/lib/supabase/client";

// Real per-operator sessions now (Supabase Auth), replacing the shared-PIN
// + sessionStorage flag this used to be. The public shape — status/lock —
// is unchanged on purpose: 7 existing consumers (command-palette, the
// operator/remote/broadcast/display-manager pages) only ever destructure
// `status` and `lock`, so keeping the contract identical meant none of them
// needed to change. `unlock` is gone — it was PinGate's alone, and PinGate
// no longer exists: proxy.ts redirects unauthenticated requests to the real
// /login page before an operator route ever renders, so there's no more
// inline "enter PIN to unlock" screen to unlock.
//
// "locked" now means "no active Supabase session" rather than "PIN not yet
// entered this browser session" — in normal operation an operator never
// actually sees this state, since proxy.ts already turned back anyone
// without a session. It still matters as a live signal: if a session
// expires or is revoked while a tab is open, onAuthStateChange flips this
// to "locked" so components like command-palette (`unlocked = status ===
// "unlocked"`) react without a full reload.

type Status = AuthStatus;

// The minimal safe view of who is signed in, for the Account menu. No tokens and no metadata blob: an id, the sign-in email and
// the chosen display name when there is one. Dropped the moment the session changes or ends.
export interface AccountIdentity {
  id: string;
  email: string | null;
  name: string | null;
}

interface AuthContextValue {
  status: Status;
  /** `asked: true` says the caller has ALREADY put the keep-editing question to the person (Settings does, in its own panel), so the provider does not ask a second time. */
  lock: (opts?: { asked?: boolean; discard?: boolean }) => Promise<boolean>;
  /** Settings 10: end EVERY session of this account (explicit global scope). One bounded attempt; identity and private state are cleared only on the server's strict acknowledgement. */
  signOutEverywhere: (accountId: string, attemptId: string, onLate?: (o: EverywhereOutcome) => void, opts?: { asked?: boolean; discard?: boolean }) => Promise<EverywhereOutcome>;
  identity: AccountIdentity | null;
}

function toIdentity(session: Session | null): AccountIdentity | null {
  const u = session?.user;
  if (!u?.id) return null;
  const meta = (u.user_metadata ?? {}) as { name?: unknown; full_name?: unknown };
  const raw = typeof meta.name === "string" && meta.name.trim() ? meta.name : typeof meta.full_name === "string" ? meta.full_name : "";
  return { id: u.id, email: typeof u.email === "string" && u.email ? u.email : null, name: raw.trim() ? raw.trim().slice(0, 120) : null };
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>("checking");
  const controllerRef = useRef<IdentityController | null>(null);
  const [identity, setIdentity] = useState<AccountIdentity | null>(null);
  const identitySeq = useRef(0);

  useEffect(() => {
    const supabase = supabaseBrowser();
    // Ordering, identity and rehearsal-run clearing live in identity-controller.ts (tested).
    const controller = createIdentityController({
      getIdentity: getRawSessionUserId,
      setIdentity: setSessionUserId,
      resetRuns: resetRehearsalRuns,
      setStatus,
    });
    controllerRef.current = controller;
    const applyHydrate = controller.beginHydrate();

    const hydrateSeq = identitySeq.current;
    supabase.auth.getSession().then((result: { data: { session: Session | null } }) => {
      // A newer auth event that arrived first wins; a late getSession result is dropped.
      applyHydrate(result);
      if (identitySeq.current === hydrateSeq) setIdentity(toIdentity(result.data.session));
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      controller.onEvent(event, session);
      identitySeq.current += 1;
      setIdentity(toIdentity(session));
      // A session that changes after a channel already joined needs its own explicit push
      // (lib/supabase/client.ts realtimeReady()).
      refreshRealtimeAuth(session?.access_token ?? null);
    });

    return () => {
      controller.dispose();
      controllerRef.current = null;
      subscription.unsubscribe();
    };
  }, []);

  // ---- Who owns the sign-out? (Settings 10 R1 M1) -------------------------------------------------------------------------------------------------------------------------------------------------------
  // Every sign-out takes an owner token when it is DISPATCHED. After each await the token is checked again, and an answer that belongs to a former owner (another account, a new session of the same account, a completed
  // sign-out, an unmounted or replaced provider) applies nothing: it does not clear the new owner's identity or caches and does not navigate. Same-owner cleanup is unchanged.
  // The question (Keep editing / Discard local work and sign out) is the shared one in sign-out-question.tsx; Settings uses the same pieces in its own panel and tells the provider it has already asked.
  const question = useSignOutQuestion();
  // `asked: true` means the caller (Settings' panel) already put the SAME question and passes the person's choice in `discard`.
  const decide = (opts?: { asked?: boolean; discard?: boolean }): Promise<SignOutAnswer> => (opts?.asked ? Promise.resolve({ go: true, discard: !!opts.discard }) : question.ask());
  // The question must not outlive its owner: a different account or a completed sign-out closes it as "keep".
  useEffect(() => { question.cancel(); }, [identity?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- `question.cancel` is stable

  // Applies a CONFIRMED sign-out for the owner that sent it. Returns false only for an unconfirmed sign-out of the CURRENT owner (the caller says so); a superseded result returns true and does nothing.
  function finishSignOut(confirmed: boolean, ctl: IdentityController | null, owner: ReturnType<IdentityController["capture"]> | null, discardFor: string | null = null): boolean {
    if (!ctl || !owner || ctl !== controllerRef.current || !ctl.isCurrent(owner)) return true;
    trace("provider:finishSignOut:begin");
    const applied = ctl.signOut(confirmed, owner);
    if (!applied) return false;
    trace("provider:controller-applied");
    // KF-17: only a CONFIRMED sign-out the person chose with the work in view removes that ONE account's local work (every event, every tab). An unconfirmed one returned above and removed nothing.
    // Removal is scoped to the account that was signed in when the sign-out was DISPATCHED (never to whoever is signed in now), and an answer that belongs to a former owner returned above and removed nothing.
    const discard = discardFor ? discardLocalWork(discardFor) : null;
    identitySeq.current += 1;
    setIdentity(null);
    trace("provider:identity-cleared");
    clearReadinessCaches(); // what this device kept for offline use (essentials, the person's own call) goes with the session
    if (discard && !discard.complete) {
      // The server confirmed the sign-out, but some of the work could not be removed from this device: say so, then leave. Never report a discard that did not happen.
      trace("provider:discard-incomplete");
      rememberIncompleteDiscard(); // the same warning is shown again on the page the person lands on (where this cannot be stored, the one shown here is the only one)
      void question.tell().then(() => { trace("provider:leaveToStart"); leaveToStart(); });
      return true;
    }
    trace("provider:leaveToStart");
    leaveToStart();
    return true;
  }
  // Returns true when the caller has nothing to report: signed out, OR the person chose to keep editing (nothing was sent), OR the answer belonged to a former owner. False means NOT CONFIRMED for the current owner.
  async function lock(opts?: { asked?: boolean; discard?: boolean }): Promise<boolean> {
    const ctl = controllerRef.current, owner = ctl?.capture() ?? null;
    const account = getRawSessionUserId() ?? null; // the account whose work may be discarded, read at dispatch
    const answer = await decide(opts);
    if (!answer.go) return true;
    if (!ctl || !owner || ctl !== controllerRef.current || !ctl.isCurrent(owner)) return true;
    trace("provider:logout-request");
    const lift = answer.discard ? beginSignOutDiscard() : () => {}; // the page that started a discarding sign-out takes no edits until the answer is in (lifted whatever the answer is)
    try {
      const confirmed = await requestSignOut();
      trace(`provider:logout-response confirmed=${confirmed}`);
      return finishSignOut(confirmed, ctl, owner, answer.discard ? account : null);
    } finally { lift(); }
  }
  // Same cleanup as an ordinary sign-out, but only for the strict acknowledgement of the global request for THIS account and only for the owner that sent it. A refusal or an unknown outcome applies nothing. A reply that
  // arrives after the deadline is applied by the same rules (it is still the answer to the attempt that asked).
  async function signOutEverywhere(accountId: string, attemptId: string, onLate?: (o: EverywhereOutcome) => void, opts?: { asked?: boolean; discard?: boolean }): Promise<EverywhereOutcome> {
    const ctl = controllerRef.current, owner = ctl?.capture() ?? null;
    if (!ctl || !owner || getRawSessionUserId() !== accountId) return { kind: "refused", status: 409 }; // bound to the account this browser is signed in as, read at dispatch
    const answer = await decide(opts);
    if (!answer.go) return { kind: "kept" };
    if (ctl !== controllerRef.current || !ctl.isCurrent(owner)) return { kind: "kept" }; // the owner changed while the question was open: nothing was sent
    const discardFor = answer.discard ? accountId : null;
    const lift = answer.discard ? beginSignOutDiscard() : () => {}; // see lock(): no edits on this page while the answer is awaited
    try {
      const outcome = await requestSignOutEverywhere(accountId, attemptId, fetch, undefined, (late) => { if (late.kind === "done") finishSignOut(true, ctl, owner, discardFor); onLate?.(late); });
      // The outcome is returned as it was (a real acknowledgement is "done" whoever owns the browser now); only the SIDE EFFECTS are owner-fenced inside finishSignOut.
      if (outcome.kind === "done") finishSignOut(true, ctl, owner, discardFor);
      return outcome;
    } finally { lift(); }
  }

  return (
    <AuthContext.Provider value={{ status, lock, signOutEverywhere, identity }}>
      {children}
      {question.dialog}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
