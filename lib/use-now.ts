"use client";

import { useEffect, useState } from "react";

/** The device clock in ms, refreshed on an interval (and when the tab comes back), so a screen can show ages without reading the clock while rendering. */
export function useNowMs(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    const onVis = () => document.visibilityState === "visible" && setNow(Date.now());
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [everyMs]);
  return now;
}
