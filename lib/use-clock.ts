"use client";

import { useMemo } from "react";
import { useEventClock } from "@/lib/event-context";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";

// Shell clock readout for Console surfaces. KF-003: it reads the same shared server-time reference as the live countdowns
// (lib/time-reference), so the header clock can't contradict the cue timer on a device whose wall clock is wrong. The time ENGINE is
// untouched; only the formatting follows the event: its time zone and 12/24-hour choice (the same context Settings and Plan use),
// with the zone named when the event's zone is not this device's. With no event zone it is this device's time, and says so. Renders
// nothing on the server and the first client render, so hydration matches, then ticks with the shared reference.
export interface ClockReadout {
  time: string;
  /** Short zone name (e.g. "PDT") when the event has its own zone; otherwise null. */
  zone: string | null;
  basis: "event" | "device";
  /** Human sentence for a tooltip. */
  describe: string;
}

function validZone(z: string | undefined): string | undefined {
  if (!z) return undefined;
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return z; } catch { return undefined; }
}

export function useClockReadout(): ClockReadout | null {
  const clock = useLiveClock();
  const { timezone, timeFormat } = useEventClock();
  const zone = validZone(timezone);
  const fmt = useMemo(
    () => new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: timeFormat === "24h" ? "h23" : "h12" }),
    [zone, timeFormat]
  );
  const zoneFmt = useMemo(() => (zone ? new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }) : null), [zone]);
  if (!clock) return null;
  const date = new Date(clock.nowMs);
  const time = fmt.format(date);
  if (!zone || !zoneFmt) return { time, zone: null, basis: "device", describe: "Time on this device" };
  const name = zoneFmt.formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? zone;
  return { time, zone: name, basis: "event", describe: `Event time (${zone})` };
}

export function useClock(): string {
  return useClockReadout()?.time ?? "";
}
