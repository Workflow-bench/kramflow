"use client";

import { useEffect, useState } from "react";
import type { Alert, LiveState, Session } from "./types";
import { fetchDisplayViewPolledSeq, PollFailure } from "./shared-display-view-poll";
import type { ShareLinkInvalidReason } from "./server/share-links";
import type { OutputBasis } from "./output-status";
import type { OutputReadiness } from "./output-readiness";

// The read path for the four public TV displays — polls
// app/api/display-view/route.ts every ~2.5s instead of subscribing to
// Supabase Realtime directly. See that route's comment for why: RLS now
// scopes reads to the signed-in owner, so an anonymous share-link visitor
// (no auth.uid()) would get nothing from a direct client subscription.
// Used uniformly whether the display was reached via share-link token or
// an operator's own logged-in preview — see the approved multi-tenant
// plan's "one code path, easier to audit" reasoning.

const POLL_INTERVAL_MS = 2500;

export type DisplayConnectionStatus = "connected" | "reconnecting" | "disconnected";

// Derived from real poll outcomes, not a separate heartbeat — one failed
// poll reads as "reconnecting" (a single missed beat is normal on venue
// wifi and not worth alarming over), two or more consecutive failures
// escalate to "disconnected" (report finding #34 — this is specifically
// what was missing: nothing on any display screen distinguished "current"
// from "stale, still showing the last thing it heard"). Mirrors the same
// threshold shape lib/store.tsx's Realtime-based useConnectionStatus()
// uses for the Operator Console, just driven by poll success/failure
// instead of a channel-subscription callback, since these two surfaces
// use genuinely different sync mechanisms.
const DISCONNECTED_AFTER_FAILURES = 2;

interface LiveStateRow {
  active_session_id: string | null;
  paused_at: string | null;
  alert: Alert | null;
  progress_by_session: LiveState["progressBySession"];
  notes_overrides: LiveState["notesOverrides"];
  controller_id: string | null;
  controller_claimed_at: string | null;
  item_actuals: LiveState["itemActuals"];
}

function mapLiveState(row: LiveStateRow): LiveState {
  return {
    activeSessionId: row.active_session_id ?? "",
    progressBySession: row.progress_by_session ?? {},
    pausedAt: row.paused_at,
    alert: row.alert,
    notesOverrides: row.notes_overrides ?? {},
    controllerId: row.controller_id ?? null,
    controllerClaimedAt: row.controller_claimed_at ?? null,
    itemActuals: row.item_actuals ?? {},
  };
}

const initialLiveState: LiveState = {
  activeSessionId: "",
  progressBySession: {},
  pausedAt: null,
  alert: null,
  notesOverrides: {},
  controllerId: null,
  controllerClaimedAt: null,
  itemActuals: {},
};

export interface DisplayViewResult {
  sessions: Session[];
  liveState: LiveState;
  eventId: string | null;
  // The account-level event name — distinct from a session's own optional
  // "Display title" field (session.eventName), which is per-session and
  // frequently unset. This is what answers "what event is this?" on a
  // public display; the per-session title layers on top when present.
  eventName: string | null;
  eventVenue: string | null;
  loading: boolean;
  error: string | null;
  // A resolved-but-unauthorized response — revoked/expired/not_found/
  // no_token, exactly app/api/display-view/route.ts's `reason` field, via
  // the same ShareLinkInvalidReason enum LinkInvalid already renders for a
  // fresh navigation. Kept separate from `error` deliberately: `error`
  // also carries transient network/server failures (which *do* recover on
  // their own and should keep showing last-known content behind a
  // reconnecting badge), while this is permanent until an operator issues
  // a new link — nothing currently reads it (F-10, Phase 7B: an
  // already-open display kept rendering stale content with a healthy
  // connection badge after its link was revoked), so every display client
  // needs to branch on it explicitly rather than on `error`'s generic string.
  accessError: ShareLinkInvalidReason | "no_token" | null;
  connectionStatus: DisplayConnectionStatus;
  // When the last successful poll landed — connectionStatus alone only ever
  // says "the last poll succeeded or didn't," not "how old is what's on
  // screen right now." "Live and synced" claimed the latter while only
  // knowing the former (2026-09-01 audit, KF-001) — this is what lets
  // ConnectionBadge's stage variant show a real, quantified age instead of
  // an unconditional claim.
  lastUpdatedAt: number | null;
  /** Which plan version and run this output follows (KF-240). null until the first update, or when the server could not say. */
  output: OutputBasis | null;
  /** Accountable readiness for the Green Room / Presenter screens (KF-196): sent only to a signed-in member or a backstage link. null = none arrived. */
  readiness: OutputReadiness | null;
}

interface ViewState {
  /** Which token/event/display type this state belongs to. State for any other identity is never shown. */
  identity: string;
  sessions: Session[];
  liveState: LiveState;
  eventId: string | null;
  eventName: string | null;
  eventVenue: string | null;
  loading: boolean;
  error: string | null;
  accessError: ShareLinkInvalidReason | "no_token" | null;
  connectionStatus: DisplayConnectionStatus;
  lastUpdatedAt: number | null;
  output: OutputBasis | null;
  /** Accountable readiness for the Green Room / Presenter screens (KF-196): sent only to a signed-in member or a backstage link. null = none arrived. */
  readiness: OutputReadiness | null;
}
const blank = (identity: string): ViewState => ({ identity, sessions: [], liveState: initialLiveState, eventId: null, eventName: null, eventVenue: null, loading: true, error: null, accessError: null, connectionStatus: "connected", lastUpdatedAt: null, output: null, readiness: null });

export function useDisplayView(params: { token?: string; eventId?: string; displayType?: string }): DisplayViewResult {
  const { token, eventId: requestedEventId, displayType } = params;
  const identity = `${token ?? ""}|${requestedEventId ?? ""}|${displayType ?? ""}`;
  const [state, setState] = useState<ViewState>(() => blank(identity));
  // Nothing from another token or event is ever shown: a state for a different identity reads as the blank starting state.
  const view = state.identity === identity ? state : blank(identity);

  useEffect(() => {
    if (!token && !requestedEventId) return;
    let cancelled = false;
    let intervalId: ReturnType<typeof setInterval> | undefined = undefined;
    // Ordering of answers. Reads overlap (a slow one can answer after a later one), so each answer carries the order its request STARTED in
    // (lib/shared-display-view-poll.ts) and is applied only if newer than the last one applied. A refusal is terminal for this identity: nothing
    // that arrives afterwards, older or newer, brings the content back. A hung read is given up on by the transport, so later reads still run.
    let lastSeq = 0;
    let terminal = false;
    let failures = 0;
    const apply = (patch: (prev: ViewState) => Partial<ViewState>) =>
      setState((prev) => ({ ...(prev.identity === identity ? prev : blank(identity)), ...patch(prev.identity === identity ? prev : blank(identity)), identity }));

    function recordFailure() {
      failures += 1;
      apply(() => ({ connectionStatus: failures >= DISCONNECTED_AFTER_FAILURES ? "disconnected" : "reconnecting" }));
    }

    async function poll() {
      try {
        const base = token ? `token=${encodeURIComponent(token)}` : `eventId=${encodeURIComponent(requestedEventId!)}`;
        // displayType is passed so this query string equals the display engine's, which lets the two share one real request per tick
        // (lib/shared-display-view-poll.ts coalesces by exact query string).
        const qs = displayType ? `${base}&displayType=${encodeURIComponent(displayType)}` : base;
        const { seq, data: raw } = await fetchDisplayViewPolledSeq(qs);
        if (cancelled || terminal || seq <= lastSeq) return;
        const data = raw as {
          ok: boolean;
          reason?: ShareLinkInvalidReason | "no_token";
          error?: string;
          sessions?: Session[];
          liveState: LiveStateRow;
          eventId: string;
          eventName?: string | null;
          eventVenue?: string | null;
          output?: OutputBasis;
          readiness?: OutputReadiness;
        };
        lastSeq = seq;
        if (!data.ok) {
          const message = data.reason ?? data.error ?? "Failed to load";
          // A resolved-but-unauthorized answer (bad, revoked or expired link) is a real access error, not a network blip. It is terminal: retrying
          // never fixes it, an operator has to issue a new link, and no answer that arrives later may undo it.
          if (!data.reason) {
            apply(() => ({ error: message, loading: false }));
            recordFailure();
            return;
          }
          terminal = true;
          if (intervalId !== undefined) clearInterval(intervalId);
          apply(() => ({ error: message, loading: false, accessError: data.reason! }));
          return;
        }
        failures = 0;
        apply(() => ({
          sessions: data.sessions ?? [],
          liveState: mapLiveState(data.liveState),
          eventId: data.eventId,
          eventName: data.eventName ?? null,
          eventVenue: data.eventVenue ?? null,
          output: data.output ?? null,
          readiness: data.readiness ?? null,
          error: null,
          accessError: null,
          loading: false,
          lastUpdatedAt: Date.now(),
          connectionStatus: "connected",
        }));
      } catch (e) {
        if (cancelled || terminal) return;
        const seq = e instanceof PollFailure ? e.seq : Infinity;
        if (seq <= lastSeq) return; // a read that started before the last applied answer says nothing about now
        if (seq !== Infinity) lastSeq = seq;
        apply(() => ({ error: "network" }));
        recordFailure();
      }
    }

    poll();
    intervalId = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [token, requestedEventId, displayType, identity]);

  return {
    sessions: view.sessions,
    liveState: view.liveState,
    eventId: view.eventId,
    eventName: view.eventName,
    eventVenue: view.eventVenue,
    loading: view.loading,
    error: view.error,
    accessError: view.accessError,
    connectionStatus: view.connectionStatus,
    lastUpdatedAt: view.lastUpdatedAt,
    output: view.output,
    readiness: view.readiness,
  };
}
