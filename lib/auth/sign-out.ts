// The one client-side sign-out contract (KF-016). Returns true only when the
// server confirms the session was removed. Every logout entry point navigates
// on true and shows an honest failure on false; none of them treats an attempt
// as a success. False means NOT CONFIRMED: after a timeout or a lost answer the session may or may not have ended.
export async function requestSignOut(fetchImpl: typeof fetch = fetch, ms = 20_000): Promise<boolean> {
  // Ends THIS browser session only (the server sends the explicit local scope). Bounded: a transport that never answers, even one that ignores abort, ends as "not confirmed", never an endless spinner.
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The request is NOT aborted at the deadline: it may already have been carried out, so a late answer is still read (onLate).
  const deadline = new Promise<boolean>((resolve) => { timer = setTimeout(() => { ctl.abort(); resolve(false); }, ms); });
  const work = (async () => {
    try {
      const res = await fetchImpl("/api/auth/logout", { method: "POST", signal: ctl.signal });
      // The agreed acknowledgement of an ORDINARY sign-out is exactly a 200 whose body names the LOCAL scope. Any other status, a body that is unreadable, partial, or names another scope (a global answer is not proof that THIS
      // browser session ended the way it was asked to) stays unconfirmed, and the caller clears nothing.
      if (res.status !== 200) return false;
      const body = (await res.json().catch(() => null)) as { ok?: unknown; scope?: unknown } | null;
      return !!body && body.ok === true && body.scope === "local";
    } catch {
      return false;
    }
  })();
  try { return await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
}

// ---- Sign out EVERYWHERE (Settings 10 / D03) ----------------------------------------------------------------------------------------------------------------------------------------------------------------
export type EverywhereOutcome =
  | { kind: "done" }                         // the server's strict acknowledgement for THIS account and THIS attempt
  | { kind: "kept" }                         // the person chose to keep editing: NOTHING was sent
  | { kind: "refused"; status: number }      // a definite refusal before anything was ended (not recognised, other account, not signed in)
  | { kind: "unknown" };                     // lost, hung, failed or malformed: the request may or may not have been carried out
export const EVERYWHERE_DEADLINE_MS = 20_000;

/**
 * ONE bounded attempt to end every session of the account. Never retried here. The deadline is a race as well as an abort, so a transport that ignores abort still ends as `unknown`. A reply counts as `done` only when it is
 * a 200 whose body names the global scope, this account and this attempt; anything else that arrived is `refused` (a 4xx before any change) or `unknown` (a 5xx, an unreadable or contradictory body, a timeout, a lost reply).
 * `unknown` is NOT "nothing changed" and NOT "still signed in everywhere".
 * The attempt id is only ECHOED by the server: it is a label so an answer can be matched to the attempt that asked, NOT a replay fence. Sending the same intent twice is two separate requests to the sign-in service.
 * `onLate` receives the answer of a request that ENDED as `unknown` at the deadline but whose reply arrived afterwards, so a late acknowledgement is not lost; it belongs only to this attempt.
 */
export async function requestSignOutEverywhere(accountId: string, attemptId: string, fetchImpl: typeof fetch = fetch, ms = EVERYWHERE_DEADLINE_MS, onLate?: (o: EverywhereOutcome) => void): Promise<EverywhereOutcome> {
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<EverywhereOutcome>((resolve) => { timer = setTimeout(() => { ended = true; resolve({ kind: "unknown" }); }, ms); });
  const work = (async (): Promise<EverywhereOutcome> => {
    try {
      const res = await fetchImpl("/api/auth/logout-all", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "sign-out-everywhere", accountId, attemptId }) });
      const body = (await res.json().catch(() => null)) as { ok?: unknown; scope?: unknown; accountId?: unknown; attemptId?: unknown } | null;
      if (res.status === 200) return body && body.ok === true && body.scope === "global" && body.accountId === accountId && body.attemptId === attemptId ? { kind: "done" } : { kind: "unknown" };
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 409) return { kind: "refused", status: res.status };
      return { kind: "unknown" };
    } catch { return { kind: "unknown" }; }
  })();
  // A reply that lost the race against the deadline is still the answer to THIS attempt (a reply that never comes simply stays `unknown`).
  void work.then((o) => { if (ended && onLate && o.kind !== "unknown") onLate(o); });
  try { return await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
}
