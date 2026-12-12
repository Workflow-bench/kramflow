"use client";

import { requestLiveClockSync, useLiveClock } from "@/lib/time-reference/use-live-clock";

// KF-003 compatibility adapter. Time sampling now lives in one shared
// per-document reference (lib/time-reference/reference-clock.ts) instead of
// each display page and use-register-display running its own five-sample
// burst. Kept only for the display registry heartbeat, which reports the
// latency estimate and asks for a resync on mount.
//
// It deliberately exposes no offset: live timers read the corrected "now"
// from useLiveClock() directly, so there is nothing to add an offset to
// (adding one would apply the correction twice).
//
// `resync` is called automatically by use-register-display, so it maps to
// the AUTOMATIC request (paced by the failure backoff), never to the
// operator's manual Retry (KF-003 R1).
export interface TimeSyncResult {
  /** Estimated one-way latency (half the accepted sample's round trip), in ms. */
  latencyMs: number | null;
  /** True once a server sample has been accepted in this document. */
  synced: boolean;
  /** Ask for a fresh reference; paced by the shared clock's backoff and skipped while one is recent. */
  resync: () => void;
}

export function useTimeSync(): TimeSyncResult {
  const clock = useLiveClock();
  return {
    latencyMs: clock?.rttMs != null ? clock.rttMs / 2 : null,
    synced: clock !== null && clock.status !== "unsynchronized",
    resync: requestLiveClockSync,
  };
}
