"use client";

import { useEffect, useRef } from "react";
import { useDisplayEngine } from "./store";
import { useDisplayEngineIdentity } from "./context";
import { useTimeSync } from "./use-time-sync";
import type { DisplayCommand, DisplayInstance, DisplayType } from "./types";

const HEARTBEAT_INTERVAL_MS = 15000;
// One missed heartbeat (plus a little slack) reads as "stale" rather than
// jumping straight from healthy to offline — the same "degrading before
// declared dead" shape as ConnectionBadge's own STALE_AFTER_MS, just tuned
// to this system's slower 15s cadence instead of Realtime's. Three missed
// heartbeats (unchanged from the original single threshold) still means
// offline — this doesn't move that line, just adds a warning before it.
const STALE_AFTER_MS = 20000;
export const OFFLINE_AFTER_MS = 45000;

export type DisplayHealth = "online" | "stale" | "offline";

export function getDisplayStatus(display: DisplayInstance, nowMs: number): DisplayHealth {
  const age = nowMs - Date.parse(display.lastSeenAt);
  if (age > OFFLINE_AFTER_MS) return "offline";
  if (age > STALE_AFTER_MS) return "stale";
  return "online";
}

/**
 * Call once from any display page. Registers this browser tab in the
 * Display Registry, sends a heartbeat (with a latency sample) on an
 * interval, and hands back any pending command the Display Manager has
 * issued (test message, force fullscreen, reload) so the page can act on
 * it and clear it.
 */
export function useRegisterDisplay(
  name: string,
  type: DisplayType,
  room: string | null,
  onCommand?: (command: DisplayCommand) => void
) {
  const { state, clientId, registerDisplay, heartbeatDisplay, clearCommand, confirmRetired } = useDisplayEngine();
  const { latencyMs, resync } = useTimeSync();
  // A display route opened with an operator's own authenticated session
  // (eventId, no token) is the "Preview" surface — the fleet page's own
  // per-row iframe and its "Preview a display" links, both explicitly
  // labeled as a temporary glance, not a real output. Confirmed live this
  // was NOT actually ephemeral: the iframe shares this browser tab's own
  // sessionStorage, so its useRegisterDisplay call permanently upserted a
  // real display_registry row indistinguishable from a genuine device —
  // 32 of the demo event's 36 registry rows turned out to be exactly this,
  // accumulated from ordinary preview/testing use with no cleanup path.
  // A real provisioned output is always opened via a share-link token
  // (Displays' Copy Link/QR) — this is the one existing signal that
  // already separates "an operator glancing at their own session" from
  // "a real screen," the same axis lib/display-engine/store.tsx's own
  // ensureRemoteConnected() already branches on. Skipping registration
  // (and the heartbeat that would otherwise re-create it) for the
  // token-less case is the fix at the actual lifecycle boundary, not a
  // cleanup pass after the fact.
  const isPreview = !useDisplayEngineIdentity().token;

  const onCommandRef = useRef(onCommand);
  const latencyRef = useRef(latencyMs);
  // useDisplayEngine() returns a fresh object — including fresh
  // registerDisplay/heartbeatDisplay/resync closures — on every render, not
  // just when identity actually changes. The registration effect below used
  // to depend on those closures directly, which on a page that re-renders
  // for any reason (a ticking clock, another display's heartbeat updating
  // shared state, ...) re-ran registerDisplay() continuously: confirmed
  // live at ~4 calls/second, permanently re-asserting this display's
  // original name and silently reverting any rename made from Display
  // Manager while the display stayed open. Routing the mutators through
  // refs (the same pattern already used for onCommand/latencyMs just below)
  // lets the effect call whatever the latest closure is without needing it
  // in the dependency array.
  const registerDisplayRef = useRef(registerDisplay);
  const heartbeatDisplayRef = useRef(heartbeatDisplay);
  const resyncRef = useRef(resync);
  useEffect(() => {
    onCommandRef.current = onCommand;
    latencyRef.current = latencyMs;
    registerDisplayRef.current = registerDisplay;
    heartbeatDisplayRef.current = heartbeatDisplay;
    resyncRef.current = resync;
  });

  // clearCommand() is a round trip (writes, then Realtime echoes the change
  // back into state.registry) — until it lands, state.registry still shows
  // the same pendingCommand. state.registry itself changes constantly (a
  // heartbeat from *any* connected display re-triggers this effect's
  // dependency), so without tracking what's already been handled, the same
  // command re-fires the handler repeatedly during that window. Harmless
  // for a one-shot "reload" (the page navigates away immediately), but for
  // a command a handler turns into persistent UI state — force-fullscreen's
  // prompt, or in principle any future one — it means a user action that
  // clears that state (dismissing the prompt) gets immediately undone by
  // the next stale re-fire, making it look unresponsive. issuedAt uniquely
  // identifies a command, so it's used to skip ones already handled.
  const handledIssuedAtRef = useRef<string | null>(null);

  useEffect(() => {
    // Clock sync is harmless and still useful for a preview's own
    // countdown — only the durable registry write (register + its
    // recurring heartbeat, both of which upsert the same row) is skipped.
    resyncRef.current();
    if (isPreview) return;
    registerDisplayRef.current({ id: clientId, name, type, room });
    const interval = setInterval(() => {
      heartbeatDisplayRef.current(clientId, latencyRef.current);
    }, HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [clientId, name, type, room, isPreview]);

  useEffect(() => {
    const command = state.registry[clientId]?.pendingCommand;
    if (!command || !onCommandRef.current) return;
    if (handledIssuedAtRef.current === command.issuedAt) return;
    handledIssuedAtRef.current = command.issuedAt;
    if (command.type === "retire") {
      // KF-249: stop showing anything. Clear what this tab stored, tell the server the screen itself has stopped (the only thing that reads as 'retired'),
      // then leave for a neutral page. Anything that fails along the way leaves the retire UNCONFIRMED on the operator's side; it is never assumed.
      void (async () => {
        try { window.sessionStorage.clear(); window.localStorage.removeItem("kf:displayIdentity"); } catch { /* storage unavailable: still leave the page */ }
        try { await clearCommand(clientId); await confirmRetired(clientId); } finally { window.location.replace("/display-retired"); }
      })();
      return;
    }
    onCommandRef.current(command);
    clearCommand(clientId);
  }, [state.registry, clientId, clearCommand, confirmRetired]);

  return state.registry[clientId] ?? null;
}
