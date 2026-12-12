// useDisplayView (lib/use-display-view.ts) and useDisplayEngine's
// token-identity poll path (lib/display-engine/store.tsx) both poll
// GET /api/display-view every ~2.5s independently — the route itself
// already joins everything (sessions/liveState/displayState/
// displayRegistry/displayBroadcasts) into one response, so every open
// public TV display (reached via a share-link token, the only identity
// that polls rather than using Realtime) was firing that same 7-query
// server-side join twice every tick, each half discarding the fields it
// didn't need.
//
// Coalesces concurrent/near-concurrent requests for the identical query
// string into one real fetch, shared by both callers — not a cache in
// the sense of serving stale data past the poll interval; an in-flight
// (or very-recently-resolved) request is reused, then the entry is
// dropped so the next tick always issues a fresh fetch.
const COALESCE_WINDOW_MS = 1200;
/** A read that has not answered by now is given up on, so one hung request can never hold back later reads. */
export const POLL_TIMEOUT_MS = 10_000;

// Every REAL request gets the next number when it starts. Callers that share one request share its number. A consumer applies an answer only if its
// number is newer than the last one it applied, so an older read that answers late can never undo a newer one (a revocation, a newer cue).
let nextSeq = 0;

export interface PolledAnswer {
  /** Order in which the underlying request was started. Higher = started later. */
  seq: number;
  data: unknown;
}
/** A failed read keeps the number of the request that failed, so a late failure cannot be mistaken for the newest state either. */
export class PollFailure extends Error {
  constructor(public readonly seq: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : "poll failed");
  }
}

interface CacheEntry {
  promise: Promise<PolledAnswer>;
  startedAt: number;
}

const inFlight = new Map<string, CacheEntry>();

export function fetchDisplayViewPolledSeq(qs: string): Promise<PolledAnswer> {
  const existing = inFlight.get(qs);
  if (existing && Date.now() - existing.startedAt < COALESCE_WINDOW_MS) {
    return existing.promise;
  }

  const seq = ++nextSeq;
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), POLL_TIMEOUT_MS) : undefined;
  const promise: Promise<PolledAnswer> = fetch(`/api/display-view?${qs}`, ctl ? { signal: ctl.signal } : undefined)
    .then((res) => res.json())
    .then((data) => ({ seq, data }), (err) => { throw new PollFailure(seq, err); })
    .finally(() => { if (timer) clearTimeout(timer); });
  inFlight.set(qs, { promise, startedAt: Date.now() });
  promise.then(
    () => { if (inFlight.get(qs)?.promise === promise) inFlight.delete(qs); },
    () => { if (inFlight.get(qs)?.promise === promise) inFlight.delete(qs); }
  );
  return promise;
}

/** Kept for callers that only want the data. They get no ordering guarantee; the display hook and engine use the numbered form. */
export function fetchDisplayViewPolled(qs: string): Promise<unknown> {
  return fetchDisplayViewPolledSeq(qs).then((a) => a.data);
}
