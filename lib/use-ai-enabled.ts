"use client";

import { useEffect, useSyncExternalStore } from "react";
import { aiAvailability, type AiStatus } from "./ai-availability";

let listening = false;
function listenForReturn() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const back = () => {
    if (document.visibilityState === "visible") aiAvailability.onFocus();
  };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
}

/** The shared availability of the optional AI features: unknown, on, off (not switched on), or unreachable (couldn't check). */
export function useAiAvailability(): { status: AiStatus; recheck: () => void } {
  const status = useSyncExternalStore(aiAvailability.subscribe, aiAvailability.getSnapshot, () => "unknown" as AiStatus);
  useEffect(() => {
    listenForReturn();
    aiAvailability.start();
  }, []);
  return { status, recheck: () => aiAvailability.recheck() };
}

// true only once the server has confirmed AI is on, so buttons never flash in
// and then disappear. A failed check is NOT "off": see lib/ai-availability.ts.
export function useAiEnabled(): boolean {
  return useAiAvailability().status === "on";
}
