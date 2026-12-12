"use client";

import { useSyncExternalStore } from "react";
import { ReferenceClock, type ClockDeps, type ClockSnapshot } from "./reference-clock";

// The one live-time reference for this browser document (KF-003). Every live
// timer — Console, Remote, the shell clock and the stage outputs — reads
// from here, so they share one sampling cycle and one 1 s tick. Created
// lazily on the client only (never on the server, so no per-request or
// cross-user state); it pauses timers when nothing is subscribed but keeps
// its last accepted reference for the next subscriber. Separate tabs each
// keep their own estimate.
//
// Local Rehearsal deliberately does NOT use this: its timestamps are
// produced by the device itself (see lib/use-countdown.ts useLocalCountdown).

let clock: ReferenceClock | null = null;
let detachPageEvents: (() => void) | null = null;

function browserDeps(): ClockDeps {
  return {
    wallNow: () => Date.now(),
    monoNow: () => performance.now(),
    fetchTime: (signal) => fetch("/api/display-engine/time", { cache: "no-store", signal }),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id as number),
  };
}

export function getLiveClock(): ReferenceClock {
  if (!clock) clock = new ReferenceClock(browserDeps());
  return clock;
}

let subscriberCount = 0;

function attachPageEvents(c: ReferenceClock) {
  const onVisibility = () => {
    if (document.visibilityState === "visible") c.resume("resume");
  };
  const onOnline = () => c.resume("online");
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) c.resume("resume"); // restored from the back/forward cache
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pageshow", onPageShow);
  };
}

function subscribe(listener: () => void) {
  const c = getLiveClock();
  subscriberCount++;
  if (subscriberCount === 1) detachPageEvents = attachPageEvents(c);
  const unsubscribe = c.subscribe(listener);
  return () => {
    unsubscribe();
    subscriberCount--;
    if (subscriberCount === 0) {
      detachPageEvents?.();
      detachPageEvents = null;
    }
  };
}

function getSnapshot(): ClockSnapshot {
  return getLiveClock().getSnapshot();
}

function getServerSnapshot(): null {
  return null;
}

/** The live reference's snapshot (ticks once a second). Null during SSR / first render. */
export function useLiveClock(): ClockSnapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * A person pressing "Retry sync" — read-only GETs, deduplicated while a burst
 * is running. The only caller allowed to bypass the failure backoff, so it
 * must never be wired to an automatic code path.
 */
export function retryLiveClockSync() {
  getLiveClock().sync("manual");
}

/**
 * Automatic callers (e.g. display registration on mount) asking for a fresh
 * reference. Obeys the failure backoff and is skipped while a recent,
 * undisturbed reference exists — the subscription already samples.
 */
export function requestLiveClockSync() {
  getLiveClock().sync("request");
}

/** Test seam: reset the per-document singleton. Not used by product code. */
export function __resetLiveClockForTests() {
  detachPageEvents?.();
  detachPageEvents = null;
  clock?.dispose();
  clock = null;
  subscriberCount = 0;
}
