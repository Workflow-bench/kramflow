"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useNowMs } from "@/lib/use-now";
import { identityEpoch, isRefusal, useSessionIdentity } from "@/lib/readiness-cache";
import { subscribeSessionUserId } from "@/lib/auth/session-identity";
import { useEventId } from "@/lib/event-context";
import { useEventStore } from "@/lib/store";
import { useSessions } from "@/lib/use-sessions";
import { buildReadinessView } from "@/lib/readiness-view";
import { readUpcomingWindow, timeFocusFor } from "@/lib/readiness-time";
import { useEventClock } from "@/lib/event-context";
import type { Upcoming } from "@/lib/readiness-upcoming";
import type { Blocker } from "@/lib/domain/requirements";
import type { Snapshot } from "@/lib/use-readiness";

// What the Run screen and the start check know about the show's recorded needs. ONE shared reader per event (so the strip and the
// start check never poll twice), and the same derivation as the Readiness screen. It never reports "ready": it reports what is recorded
// and what blocks. Unreadable or not installed is its own answer, not "nothing blocks".
type Raw = { kind: "loading" } | { kind: "unavailable" } | { kind: "disabled" } | { kind: "ready"; snap: Snapshot; at: number; offsetMs: number };

interface Store { raw: Raw; subs: Set<() => void>; timer: ReturnType<typeof setInterval> | null; inflight: boolean }
const stores = new Map<string, Store>();
const get = (eventId: string): Store => {
  let s = stores.get(eventId);
  if (!s) stores.set(eventId, (s = { raw: { kind: "loading" }, subs: new Set(), timer: null, inflight: false }));
  return s;
};

// What was read for one identity is never shown to another: on any identity change the in-memory read is dropped and one in flight is ignored.
let watching = false;
function watchIdentity() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  subscribeSessionUserId(() => {
    for (const [eventId, s] of stores) {
      s.raw = { kind: "loading" };
      s.inflight = false;
      for (const f of s.subs) f();
      if (s.subs.size > 0) void pull(eventId);
    }
  });
}

async function pull(eventId: string) {
  watchIdentity();
  const s = get(eventId);
  if (s.inflight) return;
  s.inflight = true;
  const epoch = identityEpoch();
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/readiness`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    const d = (await res.json().catch(() => null)) as (Record<string, unknown> & { ok?: boolean; enabled?: boolean }) | null;
    if (epoch !== identityEpoch()) return; // the signed-in identity changed while this was in flight: not used
    if (isRefusal(res.status)) {
      s.raw = { kind: "unavailable" }; // refused: nothing earlier is kept
      return;
    }
    if (!res.ok || !d || d.ok !== true) throw new Error("unreadable");
    if (d.enabled === false) s.raw = { kind: "disabled" };
    else if (Array.isArray(d.requirements) && Array.isArray(d.assertions)) { const at = Date.now(); s.raw = { kind: "ready", snap: d as unknown as Snapshot, at, offsetMs: Date.parse(String(d.serverNow)) - at }; }
    else s.raw = { kind: "unavailable" };
  } catch {
    // Keep the last good read (it shows its age through `at`); with none, say it is unavailable.
    if (epoch === identityEpoch() && s.raw.kind !== "ready") s.raw = { kind: "unavailable" };
  } finally {
    if (epoch === identityEpoch()) s.inflight = false;
    for (const f of s.subs) f();
  }
}

function subscribe(eventId: string, cb: () => void) {
  const s = get(eventId);
  s.subs.add(cb);
  if (!s.timer) {
    void pull(eventId);
    s.timer = setInterval(() => document.visibilityState === "visible" && void pull(eventId), 30_000);
  }
  return () => {
    s.subs.delete(cb);
    if (s.subs.size === 0 && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  };
}

export type ShowNeeds =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "disabled" }
  | { status: "ready"; recorded: number; criticalTotal: number; blocking: number; unknown: number; stale: number; imminent: Blocker[]; /** Needs due soon by the clock (a display filter; never a blocker). null = no time input. */ upcoming: Upcoming | null; ageMs: number; stalePoll: boolean };

export function useShowNeeds(): ShowNeeds {
  const eventId = useEventId();
  useSessionIdentity(); // re-render when the identity changes so a dropped read is not shown
  const sessions = useSessions();
  const { state } = useEventStore();
  const clock = useEventClock();
  const raw = useSyncExternalStore(
    (cb) => subscribe(eventId, cb),
    () => get(eventId).raw,
    () => ({ kind: "loading" }) as Raw
  );
  const deviceNow = useNowMs(30_000);
  const showId = state.activeSessionId || null;
  const order = state.progressBySession[state.activeSessionId]?.currentOrder ?? null;
  return useMemo(() => {
    if (raw.kind !== "ready") return { status: raw.kind } as ShowNeeds;
    const ageMs = Math.max(0, deviceNow - raw.at);
    const v = buildReadinessView(raw.snap, sessions, { showId, currentOrder: order }, deviceNow + raw.offsetMs, timeFocusFor({ state, sessions, tz: clock.timezone, windowMinutes: readUpcomingWindow(), clockAgeMs: ageMs }));
    return {
      status: "ready",
      recorded: v.summary.recorded,
      criticalTotal: v.summary.critical.total,
      blocking: v.summary.critical.blocking,
      unknown: v.blockers.filter((b) => b.state === "unknown").length,
      stale: v.blockers.filter((b) => b.state === "stale").length,
      imminent: [...v.focus.imminent, ...v.focus.general],
      upcoming: v.upcoming,
      ageMs,
      stalePoll: ageMs > 90_000,
    };
  }, [raw, sessions, showId, order, deviceNow, state, clock.timezone]);
}

/** Test hook: forget what was read. */
export function __resetShowNeeds() {
  for (const s of stores.values()) if (s.timer) clearInterval(s.timer);
  stores.clear();
}
