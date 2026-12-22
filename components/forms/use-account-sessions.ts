"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import { useAuth } from "@/components/auth/auth-context";
import { parseAccountSessions, type AccountSessions } from "@/lib/auth/account-sessions";

// Settings 10: the working state of Signed-in devices, held by the Settings PAGE above the section switcher (like Chat updates and Device control), so a section switch neither re-fetches nor loses an open confirmation. It is
// scoped to the SIGNED-IN ACCOUNT + a never-reused generation: another account, a sign-out, or A -> B -> A starts from nothing, no earlier account's rows, notices or pending confirmation are visible while the new read is pending, and a
// late reply or a late sign-out answer of an older owner is silent. It never accepts a target account: the only account it can read or act on is the one this page is signed in as.
//   reads     one at a time, bounded over headers AND body (ends even if the transport ignores abort), strictly validated (account-sessions.ts), read-only. A failed first read is an error; a failed refresh keeps the SAME account's
//             last good list, marked stale with its own capture time. A definite 401/403 clears everything private at once.
//   sign out everywhere   a confirmation, then ONE bounded attempt (its own attempt id, a LABEL only: the server echoes it and keeps no replay record). A double click sends once. Nothing is retried automatically. A lost, hung or
//             unreadable reply is UNKNOWN, never "nothing changed". An UNKNOWN attempt is kept in its own list (`unresolved`), apart from the confirmation phase and from any later attempt: opening or cancelling another confirmation,
//             another attempt's refusal, or a read-only check never erases it, never settles it and never turns it into "never sent". Only its OWN late answer, a loss of access or the person choosing to stop showing it ends it
//             (the last one hides the notice only; it cannot settle or undo the request). A later send is a NEW request with its own impact, never a replay. Closing a confirmation never claims to cancel a request already sent.
export const ACCOUNT_PREFIX = "account-sessions";
const READ_MS = 15_000;
export type AccountFailure = { kind: "denied" | "unavailable" | "invalid" | "unexpected"; message: string };
export type EverywherePhase = "idle" | "confirm" | "sending";
/** One sign-out-everywhere request whose result is not known. `late` records what its OWN late answer said, if one came. */
export interface UnresolvedAttempt { attemptId: string; startedAtMs: number; late: "not-carried-out" | null }
/** The most recent attempt that finished with a refusal, shown for THAT attempt only. */
export interface LastRefusal { attemptId: string; message: string }
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: AccountFailure | null; data: AccountSessions | null; stale: string | null; busy: boolean; refreshing: boolean; readRev: number;
  phase: EverywherePhase; again: boolean; ack: boolean; unresolved: UnresolvedAttempt[]; refusal: LastRefusal | null; afterUnknown: "signed-out" | "still-signed-in" | null;
}
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, data: null, stale: null, busy: false, refreshing: false, readRev: 0, phase: "idle", again: false, ack: false, unresolved: [], refusal: null, afterUnknown: null });
const DENIED = "You're no longer signed in here, so no account details are shown.";
const at = (ms: number) => new Date(ms).toLocaleTimeString();

export interface AccountSessionsApi {
  accountId: string | null; load: S["load"]; failure: AccountFailure | null; data: AccountSessions | null; stale: string | null; busy: boolean; refreshing: boolean;
  phase: EverywherePhase; again: boolean; ack: boolean; unresolved: UnresolvedAttempt[]; refusal: LastRefusal | null; afterUnknown: S["afterUnknown"]; announce: string;
  activate: () => void; refresh: () => void; askEverywhere: () => void; cancelEverywhere: () => void; confirmEverywhere: (opts?: { discard?: boolean }) => Promise<void>; setAck: (v: boolean) => void;
  /** Hides the notice of one unresolved attempt. Presentation only: it cannot settle, undo or cancel that request. */
  stopShowing: (attemptId: string) => void; dismissRefusal: () => void;
}

export function useAccountSessions(): AccountSessionsApi {
  const { userId } = useNavPrefs();
  const auth = useAuth();
  const scopeKey = userId ? `${ACCOUNT_PREFIX}|${userId}` : "";
  const { gen, genRef } = useScopedOwner(scopeKey);
  const [s, setS] = useState<S>(() => blank(gen));
  if (s.gen !== gen) setS(blank(gen)); // a new account starts from nothing, in the same render
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const [wanted, setWanted] = useState(false);
  const activate = useCallback(() => setWanted(true), []);
  const inFlight = useRef(false);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const signOutEverywhere = useRef(auth.signOutEverywhere);
  useEffect(() => { signOutEverywhere.current = auth.signOutEverywhere; });

  useEffect(() => {
    if (!userId || !wanted) return;
    let live = true;
    const mine = gen, me = userId;
    inFlight.current = true;
    const ok = () => live && genRef.current === mine;
    const fail = (failure: AccountFailure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.data) return { ...h, busy: false, refreshing: false, stale: `${failure.message} Showing the list read at ${at(h.data.capturedAtMs)}; it may not be current.` };
      return { ...h, busy: false, refreshing: false, load: "failed", failure };
    });
    // Definite loss of access: every private row, the confirmation and its notices go at once. An unknown sign-out outcome is kept (it is about to matter most) with what this finding adds.
    const cleared = () => setS((h) => (h.gen !== mine ? h : { ...h, busy: false, refreshing: false, load: "failed", failure: { kind: "denied", message: DENIED }, data: null, stale: null, phase: h.phase === "sending" ? "sending" : "idle", ack: false, afterUnknown: h.unresolved.length || h.phase === "sending" ? "signed-out" : null, refusal: null }));
    boundedRead("/api/auth/sessions", READ_MS).then((r) => {
      if (!ok()) { if (live && genRef.current === mine) inFlight.current = false; return; }
      inFlight.current = false;
      if (r.status === 401 || r.status === 403) return cleared();
      if (!r.ok) return fail({ kind: "unavailable", message: "The account details couldn't be read. That doesn't mean anything about your sessions has changed." });
      const p = parseAccountSessions(r.json, me);
      if (p.kind === "invalid") return fail({ kind: "invalid", message: "The answer was incomplete, for another account or didn't match what this page expects, so nothing is shown from it." });
      if (p.kind === "unexpected") return fail({ kind: "unexpected", message: `${p.why} This page can't confirm or use that.` });
      setS((h) => (h.gen === mine ? { ...h, busy: false, refreshing: false, load: "ready", failure: null, data: p.value, stale: null, afterUnknown: h.unresolved.length ? "still-signed-in" : h.afterUnknown } : h));
    }).catch(() => { if (ok()) { inFlight.current = false; fail({ kind: "unavailable", message: "The account details took too long to read or the connection failed. That doesn't mean anything about your sessions has changed." }); } });
    return () => { live = false; inFlight.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [userId, wanted, gen, s.readRev]);

  const refresh = useCallback(() => { if (inFlight.current) return; setS((h) => (h.busy ? h : { ...h, busy: true, refreshing: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const, failure: null } : {}) })); }, []);
  const askEverywhere = useCallback(() => setS((h) => (h.phase === "idle" ? { ...h, phase: "confirm", again: h.unresolved.length > 0, ack: false } : h)), []);
  // Cancel, Escape and the backdrop all end here: nothing was sent, and nothing earlier is touched. While a request is in flight the dialog cannot be closed, and nothing here claims to cancel it.
  const cancelEverywhere = useCallback(() => setS((h) => (h.phase === "confirm" ? { ...h, phase: "idle", ack: false } : h)), []);
  const setAck = useCallback((v: boolean) => setS((h) => (h.phase === "confirm" ? { ...h, ack: v } : h)), []);
  const stopShowing = useCallback((id: string) => setS((h) => ({ ...h, unresolved: h.unresolved.filter((u) => u.attemptId !== id), afterUnknown: h.unresolved.some((u) => u.attemptId !== id) ? h.afterUnknown : null })), []);
  const dismissRefusal = useCallback(() => setS((h) => ({ ...h, refusal: null })), []);

  const confirmEverywhere = useCallback(async (opts?: { discard?: boolean }) => {
    const cur = ref.current;
    if (sending.current || cur.phase !== "confirm" || !userId) return; // a second click while the first is in flight does nothing
    if (cur.again && !cur.ack) return; // a new request after an unknown one needs the explicit acknowledgement
    sending.current = true;
    const mine = gen;
    const attemptId = crypto.randomUUID(); // a label for THIS attempt only
    const startedAtMs = Date.now();
    setS((h) => (h.gen === mine ? { ...h, phase: "sending" } : h));
    // The answer of a request that ended as unknown at the deadline but arrived later. It belongs ONLY to its own attempt.
    const onLate = (o: { kind: string }) => {
      if (!mounted.current || genRef.current !== mine) return;
      if (o.kind === "refused") setS((h) => (h.gen !== mine ? h : { ...h, unresolved: h.unresolved.map((u) => (u.attemptId === attemptId ? { ...u, late: "not-carried-out" as const } : u)) }));
    };
    // the panel asked the keep-editing question before calling this, so the provider is told it has been asked
    let outcome: Awaited<ReturnType<typeof auth.signOutEverywhere>>;
    try { outcome = await signOutEverywhere.current(userId, attemptId, onLate, { asked: true, discard: !!opts?.discard }); } catch { outcome = { kind: "unknown" }; }
    sending.current = false;
    if (!mounted.current || genRef.current !== mine) return; // an older account's answer never settles a newer account's view
    if (outcome.kind === "done") return; // done: the auth provider has already cleared this browser's identity and is leaving the page
    setS((h) => {
      if (h.gen !== mine) return h;
      if (outcome.kind === "kept") return { ...h, phase: "idle", ack: false };
      if (outcome.kind === "refused") {
        const message = outcome.status === 401 ? "You're no longer signed in, so this request ended nothing." : outcome.status === 409 ? "This request didn't match the account you're signed in as, so it ended nothing." : "This request wasn't accepted, so it ended nothing.";
        return { ...h, phase: "idle", ack: false, refusal: { attemptId, message } }; // says nothing about any EARLIER attempt
      }
      return { ...h, phase: "idle", ack: false, unresolved: [...h.unresolved, { attemptId, startedAtMs, late: null }], afterUnknown: null };
    });
  }, [gen, genRef, userId, auth]);

  const announce = s.phase === "sending" ? "Signing out everywhere. Waiting for the sign-in service."
    : s.unresolved.length ? "The result of an earlier sign-out-everywhere request is not known." : s.refusal ? "The last sign-out-everywhere request ended nothing."
    : s.refreshing ? "Reading your account again." : s.load === "ready" && !s.stale ? "Account details ready." : s.load === "loading" ? "Loading your account details." : "";
  return { accountId: userId, load: s.load, failure: s.failure, data: s.data, stale: s.stale, busy: s.busy, refreshing: s.refreshing, phase: s.phase, again: s.again, ack: s.ack, unresolved: s.unresolved, refusal: s.refusal, afterUnknown: s.afterUnknown, announce, activate, refresh, askEverywhere, cancelEverywhere, confirmEverywhere, setAck, stopShowing, dismissRefusal };
}
