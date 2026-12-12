"use client";

import { useEffect, useState } from "react";
import { computeRemainingSeconds } from "@/lib/timing";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";

export interface CountdownResult {
  remainingSeconds: number;
  fraction: number; // elapsed / total, can exceed 1 on overrun
  isOverrun: boolean;
  label: string; // "mm:ss"
}

// Two clock domains (KF-003), kept explicit so they're never mixed:
//   - useLiveCountdown: for the live show. startedAt/pausedAt are written by
//     the server, so "now" is the shared server-time reference
//     (lib/time-reference). Console and Remote use this.
//   - useLocalCountdown: for local Rehearsal, whose timestamps are produced
//     by this device's own clock and never leave it. Using server time there
//     would mix domains, so it keeps the device clock and polls nothing.

/** Pure: elapsed is always (now − startedAt), frozen at pausedAt while on Hold. */
export function computeCountdown(
  nowMs: number | null,
  startedAt: string | null,
  durationMinutes: number,
  pausedAt: string | null
): CountdownResult {
  const totalSeconds = durationMinutes * 60;
  if (!startedAt || nowMs === null) {
    return { remainingSeconds: totalSeconds, fraction: 0, isOverrun: false, label: formatDuration(totalSeconds) };
  }
  const remainingSeconds = computeRemainingSeconds(
    Date.parse(startedAt),
    durationMinutes,
    pausedAt ? Date.parse(pausedAt) : null,
    nowMs
  );
  const elapsedSeconds = totalSeconds - remainingSeconds;
  return {
    remainingSeconds,
    fraction: totalSeconds > 0 ? elapsedSeconds / totalSeconds : 0,
    isOverrun: remainingSeconds < 0,
    label: formatDuration(Math.abs(remainingSeconds)),
  };
}

/** Live show countdown on the shared server-time reference. */
export function useLiveCountdown(startedAt: string | null, durationMinutes: number, pausedAt: string | null = null): CountdownResult {
  // Null on the server and the first client render, so hydration matches
  // (both show the static duration).
  const clock = useLiveClock();
  return computeCountdown(clock?.nowMs ?? null, startedAt, durationMinutes, pausedAt);
}

/** Local Rehearsal countdown on this device's own clock (its timestamps are local too). */
export function useLocalCountdown(startedAt: string | null, durationMinutes: number, pausedAt: string | null = null): CountdownResult {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // Interval callback (not the effect body) calls setState, so the first
    // tick lands ~1s after mount — same as before KF-003.
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return computeCountdown(now, startedAt, durationMinutes, pausedAt);
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
