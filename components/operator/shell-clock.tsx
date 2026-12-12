"use client";

import { useClockReadout } from "@/lib/use-clock";

// The plain shell clock. A leaf on purpose: it is the only thing in the header that re-renders every second, so the navigation and
// the rest of the header never re-render (or get re-measured) on the clock tick. Hidden from assistive technology so it does not
// announce every second.
export function ShellClock() {
  const r = useClockReadout();
  if (!r) return null;
  return (
    <span className="hidden lg:inline tnum" aria-hidden="true" title={r.describe} data-shell-clock data-clock-basis={r.basis}>
      {r.time}
      {r.zone && <span className="ml-1 text-muted-2">{r.zone}</span>}
    </span>
  );
}
