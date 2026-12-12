"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { Session } from "./types";
import { supabaseBrowser } from "./supabase/client";
import { useEventId } from "./event-context";

// Client-side sessions/programs store — one instance per eventId (see
// lib/store.tsx's comment on why this changed from a single module-level
// singleton). Fetches once per event, then subscribes to Supabase Realtime
// on sessions/programs/partitions/auditoriums *filtered to that event_id*
// so an Excel upload or form edit shows up on every open display for that
// event without a refresh — and, just as importantly, never fires for a
// different operator's event sharing the same browser's Realtime socket.

interface SessionsInstance {
  eventId: string;
  cachedSessions: Session[];
  initialized: boolean;
  hydrating: boolean;
  // Distinct from `hydrating`: that flips true/false on every realtime-
  // triggered refetch too, which would flicker a loading skeleton back in
  // on every background update. This instead answers "has the *first* fetch
  // for this event ever completed" — the thing operator/page.tsx and any
  // other consumer actually needs to tell "still loading" apart from
  // "loaded, and there really are zero sessions" (previously indistinguishable
  // — see the 2026-09-01 UI/UX audit's P1 finding #2, "false 'No sessions
  // yet' state while loading").
  hasLoadedOnce: boolean;
  /** Why the last background refresh failed, while the last good plan stays shown. null = the last refresh worked. */
  refreshError: string | null;
  listeners: Set<() => void>;
  /** A refetch was requested while one was running: run once more when it ends, so a change is never missed. */
  again: boolean;
}

const instances = new Map<string, SessionsInstance>();
const EMPTY_SESSIONS: Session[] = [];

function getInstance(eventId: string): SessionsInstance {
  let inst = instances.get(eventId);
  if (!inst) {
    inst = {
      eventId,
      cachedSessions: EMPTY_SESSIONS,
      initialized: false,
      hydrating: false,
      hasLoadedOnce: false,
      refreshError: null,
      listeners: new Set(),
      again: false,
    };
    instances.set(eventId, inst);
  }
  return inst;
}

function notify(inst: SessionsInstance) {
  for (const listener of inst.listeners) listener();
}

// The plan is read from the server, which scopes it to the signed-in member's role (inventory KF-287). The browser
// no longer queries the tables directly, so presenter contacts are never part of a viewer's data. Realtime below
// only says "something changed"; its payload is not used.
async function hydrate(inst: SessionsInstance): Promise<void> {
  if (inst.hydrating) {
    inst.again = true;
    return;
  }
  inst.hydrating = true;
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(inst.eventId)}/plan`, { cache: "no-store" });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; sessions?: Session[] } | null;
    if (!res.ok || !data || data.ok !== true || !Array.isArray(data.sessions)) throw new Error(`plan read failed (${res.status})`);
    inst.cachedSessions = data.sessions;
    inst.refreshError = null;
  } catch (err) {
    // The plan already on screen is kept (KF-255): a failed refresh only sets a note, it never empties the list.
    console.error("[use-sessions] fetch failed:", err);
    inst.refreshError = "Couldn't refresh the plan. Showing the last version this screen received.";
  } finally {
    inst.hydrating = false;
    inst.hasLoadedOnce = true;
    notify(inst);
  }
  if (inst.again) {
    inst.again = false;
    await hydrate(inst);
  }
}

function ensureBrowserListeners(inst: SessionsInstance) {
  if (inst.initialized || typeof window === "undefined") return;
  inst.initialized = true;

  const client = supabaseBrowser();
  const filter = `event_id=eq.${inst.eventId}`;
  client
    .channel(`sessions-programs-sync:${inst.eventId}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter }, () => hydrate(inst))
    .on("postgres_changes", { event: "*", schema: "public", table: "programs", filter }, () => hydrate(inst))
    // fetchSessions() joins partitions/auditoriums into the same Session[]
    // shape it returns — without these, a stand-alone edit to either (not
    // accompanied by a sessions/programs change, e.g. renaming a partition
    // or an auditorium) wouldn't trigger a refetch at all.
    .on("postgres_changes", { event: "*", schema: "public", table: "partitions", filter }, () => hydrate(inst))
    .on("postgres_changes", { event: "*", schema: "public", table: "auditoriums", filter }, () => hydrate(inst))
    .subscribe();
}

// For a caller that just created/edited a session itself and needs the
// list to reflect that immediately, rather than waiting on this store's
// own Realtime subscription. That subscription is usually fast enough,
// but has a real race window right after a fresh event's cue-sheet page
// first mounts: creating a session before this store's channel has
// finished subscribing means the INSERT's postgres_changes event is
// never delivered (Realtime doesn't replay missed events), and nothing
// else ever calls hydrate() again — the page stays on stale/empty
// sessions indefinitely, confirmed live. Item creation's own onSaved
// already avoids this by calling loadRows() directly; session creation
// was missing the equivalent call. Safe to call for any reason, not just
// this race — a plain refetch, not a second source of truth.
export function refetchSessions(eventId: string): Promise<void> {
  return hydrate(getInstance(eventId));
}

export function useSessions(): Session[] {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      ensureBrowserListeners(inst);
      inst.listeners.add(callback);
      if (!inst.hydrating && inst.cachedSessions.length === 0) {
        hydrate(inst).then(callback);
      }
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  const getSnapshotFn = useMemo(() => () => inst.cachedSessions, [inst]);
  return useSyncExternalStore(
    subscribeFn,
    getSnapshotFn,
    () => EMPTY_SESSIONS
  );
}

// Sibling hook rather than a `{ sessions, loading }` return shape on
// useSessions() itself — every existing call site destructures it as a bare
// array, and changing that shape would be a much larger, riskier edit than
// the one bug this hook exists to fix. Subscribes to the same instance, so
// it shares one Realtime channel/fetch with useSessions() rather than
// duplicating either.
export function useSessionsLoading(): boolean {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      ensureBrowserListeners(inst);
      inst.listeners.add(callback);
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  const getSnapshotFn = useMemo(() => () => !inst.hasLoadedOnce, [inst]);
  return useSyncExternalStore(subscribeFn, getSnapshotFn, () => true);
}

/** KF-255: a note when the plan could not be refreshed. The list on screen is the last one received, never an empty one. */
export function useSessionsRefreshError(): string | null {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      ensureBrowserListeners(inst);
      inst.listeners.add(callback);
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  return useSyncExternalStore(subscribeFn, () => inst.refreshError, () => null);
}
