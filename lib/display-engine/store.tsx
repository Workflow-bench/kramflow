"use client";

import { createSliceSequencer, refetchOnSubscribe, type ChannelStatus } from "./first-connect";
import { BUILD_ID } from "@/lib/build-id";
import { useMemo, useSyncExternalStore } from "react";
import type { REALTIME_SUBSCRIBE_STATES } from "@supabase/supabase-js";
import { getTransport, type TransportStatus } from "./transport";
import { supabaseBrowser } from "@/lib/supabase/client";

// Every remote call goes through this factory. Product code uses the browser
// client; tests replace it through __testing.setRemoteClient (KF-036.9 seam).
let remoteClientFactory: () => ReturnType<typeof supabaseBrowser> = () => supabaseBrowser();
import { fetchDisplayViewPolledSeq } from "@/lib/shared-display-view-poll";
import { isDefinitiveAccessDenial, whileAccessValid } from "./access-gate";
import { createInitialEngineState } from "./defaults";
import { useDisplayEngineIdentity, type DisplayEngineIdentity } from "./context";
import type {
  BroadcastDraft,
  BroadcastMessage,
  BroadcastTarget,
  BroadcastTemplate,
  BroadcastType,
  DisplayCommand,
  DisplayEngineState,
  DisplayGroup,
  DisplayInstance,
  DisplayType,
  EngineMessage,
  HoldState,
  TimerMode,
  TimerState,
  TimerThresholds,
} from "./types";

// ---------------------------------------------------------------------------
// This store now has two halves, not one:
//
// - Hold/Timer/Speaker-Ready/Registry/active+scheduled+history Broadcasts
//   live in Supabase (supabase/schema.sql's display_state/display_registry/
//   display_broadcasts) — one row/set per *event* now, not a global
//   singleton, so the remote slice is a per-identity instance (keyed by
//   eventId or share-link token, mirroring lib/store.tsx's per-eventId
//   instance map). Identity comes from <DisplayEngineProvider> (see
//   ./context.tsx) rather than a hook parameter, since many nested
//   consumers (BroadcastOverlay, OperatorBroadcastPanel,
//   use-display-timer.ts) call useDisplayEngine() directly and would
//   otherwise need eventId/token prop-drilled through every layer.
//   An authenticated operator's own instance (eventId known) reads via
//   Realtime, same as before. An anonymous share-link visitor (token,
//   no auth.uid()) can't — RLS returns nothing for a client with no
//   session — so that instance polls GET /api/display-view instead,
//   the same route lib/use-display-view.ts already established for
//   live_state/sessions.
// - Groups/Broadcast templates/favorites/drafts stay local — operator UI
//   configuration, not live show state, out of scope for the Supabase
//   migration (see docs/DISPLAY_ENGINE.md). Same localStorage +
//   BroadcastChannel sync as before, a single global slice shared across
//   every open instance in this browser (not event-scoped — it's this
//   browser's own preferences, never sent anywhere).
//
// useDisplayEngine()'s public return shape is unchanged — every consuming
// component (HoldScreen, BroadcastOverlay, every display page) keeps
// working without modification, as long as it renders under a
// <DisplayEngineProvider eventId={...}> or <DisplayEngineProvider token={...}>.
// ---------------------------------------------------------------------------

const LOCAL_STORAGE_KEY = "kramflow.display-engine.local.v1";
const CLIENT_ID_KEY = "kramflow.display-engine.client-id";
const POLL_INTERVAL_MS = 2500;

function readClientId(): string {
  if (typeof window === "undefined") return "server";
  let id = window.sessionStorage.getItem(CLIENT_ID_KEY);
  if (!id) {
    id = `client-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
    window.sessionStorage.setItem(CLIENT_ID_KEY, id);
  }
  return id;
}

export function newId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

const clientId = typeof window !== "undefined" ? readClientId() : "server";

// ---------------------------------------------------------------------------
// Local slice — groups, broadcast templates/favorites/drafts. Global, not
// per-instance (see comment above).
// ---------------------------------------------------------------------------

interface LocalSlice {
  groups: Record<string, DisplayGroup>;
  templates: BroadcastTemplate[];
  favorites: string[];
  drafts: BroadcastDraft[];
}

function initialLocalSlice(): LocalSlice {
  const initial = createInitialEngineState();
  return {
    groups: initial.groups,
    templates: initial.broadcasts.templates,
    favorites: initial.broadcasts.favorites,
    drafts: initial.broadcasts.drafts,
  };
}

let localSlice: LocalSlice = initialLocalSlice();
let localHydrated = false;
let localTransportConnected = false;

function persistLocal(slice: LocalSlice) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(slice));
  } catch {
    // localStorage can throw (quota, private mode) — same-tab state still works.
  }
}

function readLocalFromStorage(): LocalSlice {
  if (typeof window === "undefined") return initialLocalSlice();
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) return { ...initialLocalSlice(), ...(JSON.parse(raw) as LocalSlice) };
  } catch {
    // fall through to default
  }
  return initialLocalSlice();
}

function ensureLocalTransportConnected() {
  if (localTransportConnected || typeof window === "undefined") return;
  localTransportConnected = true;
  const transport = getTransport();
  transport.subscribe((message: EngineMessage) => {
    if (message.senderId === clientId) return;
    if (message.type === "state-sync") {
      localSlice = message.payload as LocalSlice;
      persistLocal(localSlice);
      rebuildAll();
    }
  });
  transport.onStatusChange((status) => {
    transportStatus = status;
    notifyStatus();
  });
  transport.connect();
}

function commitLocal(next: LocalSlice) {
  localSlice = next;
  persistLocal(next);
  ensureLocalTransportConnected();
  getTransport().send({ type: "state-sync", payload: next, senderId: clientId, sentAt: new Date().toISOString() });
  rebuildAll();
}

// ---------------------------------------------------------------------------
// Remote slice — Hold, Timer, Speaker Ready, Registry, Broadcasts
// (active/scheduled/history). Supabase-backed, per-identity instance.
// ---------------------------------------------------------------------------

interface RegistryRow {
  id: string;
  name: string;
  type: string;
  room: string | null;
  profile_id: string | null;
  latency_ms: number | null;
  registered_at: string;
  last_seen_at: string;
  pending_command: DisplayCommand | null;
  app_version?: string | null;
  retired_at?: string | null;
}

interface DisplayStateRow {
  hold: HoldState;
  timer: TimerState;
  speaker_ready: Record<string, boolean>;
}

interface BroadcastRow {
  id: string;
  type: BroadcastType;
  title: string;
  message: string;
  icon: string | null;
  priority: 1 | 2 | 3;
  target: BroadcastTarget;
  created_at: string;
  expires_at: string | null;
  duration_seconds: number | null;
  acknowledgement_required: boolean;
  persistent: boolean;
  acknowledged_by: string[];
  scheduled_for: string | null;
  status: "scheduled" | "sent";
  dismissed_at: string | null;
}

function rowToInstance(row: RegistryRow): DisplayInstance {
  return {
    id: row.id,
    name: row.name,
    type: row.type as DisplayType,
    room: row.room,
    profileId: row.profile_id,
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
    latencyMs: row.latency_ms,
    pendingCommand: row.pending_command,
    ...("app_version" in row ? { appVersion: row.app_version ?? null } : {}),
    ...("retired_at" in row ? { retiredAt: row.retired_at ?? null } : {}),
  };
}

function rowToMessage(row: BroadcastRow): BroadcastMessage {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    icon: row.icon,
    priority: row.priority,
    target: row.target,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    durationSeconds: row.duration_seconds,
    acknowledgementRequired: row.acknowledgement_required,
    persistent: row.persistent,
    acknowledgedBy: row.acknowledged_by,
    scheduledFor: row.scheduled_for,
  };
}

interface RemoteSlice {
  registry: Record<string, DisplayInstance>;
  timer: TimerState;
  hold: HoldState;
  speakerReady: Record<string, boolean>;
  broadcastRows: BroadcastRow[];
}

function initialRemoteSlice(): RemoteSlice {
  const initial = createInitialEngineState();
  return { registry: {}, timer: initial.timer, hold: initial.hold, speakerReady: {}, broadcastRows: [] };
}

interface EngineInstance {
  key: string;
  identity: DisplayEngineIdentity;
  remoteSlice: RemoteSlice;
  cachedState: DisplayEngineState;
  listeners: Set<() => void>;
  initialized: boolean;
  remoteHydrated: boolean;
  schedulerRunning: boolean;
  // Set once this instance's poll sees a definitive access denial (revoked/
  // expired/unknown link). From then on the display stops sending its own
  // register/heartbeat and scheduler requests, which can only fail.
  accessDenied: boolean;
  /** Start order of the newest poll answer applied; an older answer arriving later is ignored. */
  lastPollSeq: number;
  // Set only for a token-identity instance's poll loop (see
  // ensureRemoteConnected below) — undefined for an eventId-identity
  // instance, which uses Realtime instead and never polls at all. Lets
  // fetchRemoteSliceViaPoll stop its own interval on a definitive
  // access-denial response (F-10 follow-up, Phase 7C.1) without a second
  // interval ever existing to leak.
  pollIntervalId?: ReturnType<typeof setInterval>;
  // One ordering guard per slice: a response applies only if no newer request for the
  // same slice has already applied (KF-036.9 stale ordering).
  sequencers: Record<SliceKey, ReturnType<typeof createSliceSequencer>>;
  // The open Realtime channel, so teardown can remove it.
  channel?: unknown;
  // Set on teardown. Responses that arrive after it are dropped, so a request made for
  // one identity or session cannot write into a later one.
  closed: boolean;
}

type SliceKey = "state" | "typeState" | "registry" | "broadcasts";

function newSequencers(): Record<SliceKey, ReturnType<typeof createSliceSequencer>> {
  return { state: createSliceSequencer(), typeState: createSliceSequencer(), registry: createSliceSequencer(), broadcasts: createSliceSequencer() };
}

function beginSlice(inst: EngineInstance, key: SliceKey): number {
  return inst.sequencers[key].begin();
}

// Applies one slice's response if it is still the newest for that slice and the
// instance is open. Returns whether it was applied.
function commitSlice(inst: EngineInstance, key: SliceKey, seq: number, patch: Partial<RemoteSlice>): boolean {
  if (inst.closed) return false;
  const applied = inst.sequencers[key].accept(seq, () => {
    inst.remoteSlice = { ...inst.remoteSlice, ...patch };
  });
  if (applied) {
    rebuild(inst);
    runSchedulerCheck(inst);
  }
  return applied;
}

const instances = new Map<string, EngineInstance>();

function identityKey(identity: DisplayEngineIdentity): string {
  return identity.eventId ?? identity.token ?? "none";
}

function getInstance(identity: DisplayEngineIdentity): EngineInstance {
  const key = identityKey(identity);
  let inst = instances.get(key);
  if (!inst) {
    inst = {
      key,
      identity,
      remoteSlice: initialRemoteSlice(),
      cachedState: createInitialEngineState(),
      listeners: new Set(),
      initialized: false,
      remoteHydrated: false,
      schedulerRunning: false,
      accessDenied: false,
      lastPollSeq: 0,
      sequencers: newSequencers(),
      closed: false,
    };
    instances.set(key, inst);
  }
  return inst;
}

// Body/query fields identifying which event a write applies to — merged
// into every remote-slice request. Exactly one of token/eventId is ever
// set per instance (matching how the four display pages and the operator
// pages each resolve their own identity), and every mutating route
// resolves the real event_id server-side from this rather than trusting
// anything else in the request. displayType rides along on every call
// (harmless for registry/broadcast/speaker-ready routes, which don't look
// at it) rather than needing a second "with type" variant — only the
// timer/hold routes actually require it, to resolve which
// display_type_state row a mutation applies to (2026-09 blocker
// remediation).
function identityBody(identity: DisplayEngineIdentity): Record<string, string> {
  const type: Record<string, string> = identity.displayType ? { displayType: identity.displayType } : {};
  if (identity.token) return { token: identity.token, ...type };
  if (identity.eventId) return { eventId: identity.eventId, ...type };
  return {};
}

function identityQuery(identity: DisplayEngineIdentity): string {
  const params = new URLSearchParams();
  if (identity.token) params.set("token", identity.token);
  else if (identity.eventId) params.set("eventId", identity.eventId);
  else return "";
  if (identity.displayType) params.set("displayType", identity.displayType);
  return `?${params.toString()}`;
}

// Hold/Timer moved out of display_state into a new per-(event, display
// type) table (2026-09 blocker remediation — see
// supabase/migrations/20260909091740_display_type_state.sql for the full why: the
// old one-row-per-*event* shape meant Presenter's own local timer/hold
// adjustments — the only display type that ever calls the mutating
// functions — silently bled into AV's and Green Room's own shown
// countdown and Hold overlay, reachable by any event-scoped share-link
// token regardless of which screen it was actually minted for). Only
// fetched when this instance declares a displayType (the four real
// display clients always do; Console instances never call
// engine.hold/engine.timer and correctly never fetch this at all).
async function fetchDisplayTypeStateRow(
  eventId: string,
  displayType: Exclude<DisplayType, "custom"> | undefined
): Promise<{ hold: HoldState; timer: TimerState } | null> {
  if (!displayType) return null;
  const client = remoteClientFactory();
  const { data, error } = await client
    .from("display_type_state")
    .select("hold, timer")
    .eq("event_id", eventId)
    .eq("display_type", displayType)
    .maybeSingle();
  if (error) {
    console.error("[display-engine] fetch display_type_state failed:", error);
    return null;
  }
  // No row yet is a real, expected case (an event created before this
  // migration's backfill ran, or the display_type_state row genuinely
  // hasn't been created for this event/type combination) — falls back to
  // the same defaults createInitialEngineState() already uses, rather
  // than leaving the previous slice's stale value in place.
  if (!data) return { hold: createInitialEngineState().hold, timer: createInitialEngineState().timer };
  return data as { hold: HoldState; timer: TimerState };
}

async function fetchRemoteSliceViaSupabase(inst: EngineInstance, eventId: string) {
  const client = remoteClientFactory();
  const seq = {
    state: beginSlice(inst, "state"),
    typeState: beginSlice(inst, "typeState"),
    registry: beginSlice(inst, "registry"),
    broadcasts: beginSlice(inst, "broadcasts"),
  };
  const [stateRes, registryRes, broadcastsRes, typeStateRow] = await Promise.all([
    client.from("display_state").select("*").eq("event_id", eventId).single(),
    client.from("display_registry").select("*").eq("event_id", eventId),
    client
      .from("display_broadcasts")
      .select("*")
      .eq("event_id", eventId)
      .order("created_at", { ascending: false }),
    fetchDisplayTypeStateRow(eventId, inst.identity.displayType),
  ]);

  // All three are checked, not just display_state — an error on the
  // registry or broadcasts query looks identical to "nothing registered"/
  // "nothing sent" once discarded via `?? []`, silently telling an
  // operator every display is offline when it's actually a query failure.
  const failed = [stateRes, registryRes, broadcastsRes].find((r) => r.error);
  if (failed) {
    console.error("[display-engine] fetch display-engine slice failed:", failed.error);
    return;
  }
  const stateRow = stateRes.data as DisplayStateRow;
  const merged: DisplayStateRow = typeStateRow
    ? { ...stateRow, hold: typeStateRow.hold, timer: typeStateRow.timer }
    : stateRow;
  commitSlice(inst, "state", seq.state, { speakerReady: stateRow.speaker_ready });
  commitSlice(inst, "typeState", seq.typeState, { timer: merged.timer, hold: merged.hold });
  commitSlice(inst, "registry", seq.registry, { registry: registryRowsToMap((registryRes.data ?? []) as RegistryRow[]) });
  commitSlice(inst, "broadcasts", seq.broadcasts, { broadcastRows: (broadcastsRes.data ?? []) as BroadcastRow[] });
}

function registryRowsToMap(rows: RegistryRow[]): Record<string, DisplayInstance> {
  const registry: Record<string, DisplayInstance> = {};
  for (const row of rows) registry[row.id] = rowToInstance(row);
  return registry;
}

// Scoped counterparts to fetchRemoteSliceViaSupabase, one per table, for
// ensureRemoteConnected's postgres_changes listeners below. A Realtime
// change on any one of display_state/display_type_state/display_registry/
// display_broadcasts used to re-fetch everything unconditionally — with
// every connected display's 15s heartbeat write being itself a
// display_registry change, that meant O(displays) heartbeats x N queries
// x every connected client every ~15s, mostly refreshing tables that
// hadn't actually changed. Each of these only re-fetches the one table
// its own listener fired for, merging into the existing remoteSlice.
async function fetchDisplayStateSlice(inst: EngineInstance, eventId: string) {
  const seq = beginSlice(inst, "state");
  const client = remoteClientFactory();
  const { data, error } = await client.from("display_state").select("*").eq("event_id", eventId).single();
  if (error) {
    console.error("[display-engine] fetch display_state failed:", error);
    return;
  }
  // Only speaker_ready comes from display_state now — hold/timer live in
  // display_type_state, refreshed by fetchDisplayTypeStateSlice below.
  const stateRow = data as DisplayStateRow;
  commitSlice(inst, "state", seq, { speakerReady: stateRow.speaker_ready });
}

async function fetchDisplayTypeStateSlice(inst: EngineInstance, eventId: string) {
  const seq = beginSlice(inst, "typeState");
  const row = await fetchDisplayTypeStateRow(eventId, inst.identity.displayType);
  if (!row) return;
  commitSlice(inst, "typeState", seq, { timer: row.timer, hold: row.hold });
}

async function fetchRegistrySlice(inst: EngineInstance, eventId: string) {
  const seq = beginSlice(inst, "registry");
  const client = remoteClientFactory();
  const { data, error } = await client.from("display_registry").select("*").eq("event_id", eventId);
  if (error) {
    console.error("[display-engine] fetch display_registry failed:", error);
    return;
  }
  commitSlice(inst, "registry", seq, { registry: registryRowsToMap((data ?? []) as RegistryRow[]) });
}

async function fetchBroadcastsSlice(inst: EngineInstance, eventId: string) {
  const seq = beginSlice(inst, "broadcasts");
  const client = remoteClientFactory();
  const { data, error } = await client
    .from("display_broadcasts")
    .select("*")
    .eq("event_id", eventId)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[display-engine] fetch display_broadcasts failed:", error);
    return;
  }
  commitSlice(inst, "broadcasts", seq, { broadcastRows: (data ?? []) as BroadcastRow[] });
}

async function fetchRemoteSliceViaPoll(inst: EngineInstance) {
  // Sequence numbers are taken before the request, so an older poll response that
  // lands after a newer one cannot overwrite it (KF-036.9).
  const seq = {
    state: beginSlice(inst, "state"),
    typeState: beginSlice(inst, "typeState"),
    registry: beginSlice(inst, "registry"),
    broadcasts: beginSlice(inst, "broadcasts"),
  };
  try {
    const base = inst.identity.token
      ? `token=${encodeURIComponent(inst.identity.token)}`
      : `eventId=${encodeURIComponent(inst.identity.eventId!)}`;
    // displayType tells the server which display_type_state row to merge
    // into the response's hold/timer fields — every real display client
    // (anonymous token or an operator's own authenticated preview) sets
    // it; a bare identity with neither is never actually reached here
    // (Console instances always take the Realtime branch below instead).
    const qs = inst.identity.displayType ? `${base}&displayType=${inst.identity.displayType}` : base;
    // Shared with lib/use-display-view.ts, which polls this exact same
    // endpoint on the same identity — every public display page renders
    // both hooks together, so this coalesces what would otherwise be two
    // independent fetches of the identical server-joined payload.
    const polled = await fetchDisplayViewPolledSeq(qs);
    // Ignore an answer once access was refused (terminal for this instance) and any answer that started before one already applied.
    if (inst.accessDenied || inst.closed || polled.seq <= inst.lastPollSeq) return;
    inst.lastPollSeq = polled.seq;
    const data = polled.data as {
      ok: boolean;
      reason?: string;
      displayState?: DisplayStateRow;
      displayRegistry?: RegistryRow[];
      displayBroadcasts?: BroadcastRow[];
    };
    if (!data.ok) {
      // F-10 follow-up (Phase 7C.1): lib/use-display-view.ts already owns
      // the user-visible LinkInvalid state for this same definitive-denial
      // response — this loop doesn't need (and must not invent) a second
      // one. It only needs to stop making requests that can never succeed
      // again until an operator issues a new link, same standard this
      // store's own eventId/Realtime branch doesn't have to meet (a
      // channel failure already has its own independent reconnect
      // semantics, untouched here).
      if (isDefinitiveAccessDenial(data.reason)) {
        inst.accessDenied = true;
        if (inst.pollIntervalId !== undefined) {
          clearInterval(inst.pollIntervalId);
          inst.pollIntervalId = undefined;
        }
      }
      return;
    }
    if (!data.displayState) return;
    commitSlice(inst, "state", seq.state, { speakerReady: data.displayState.speaker_ready });
    commitSlice(inst, "typeState", seq.typeState, { timer: data.displayState.timer, hold: data.displayState.hold });
    commitSlice(inst, "registry", seq.registry, { registry: registryRowsToMap(data.displayRegistry ?? []) });
    commitSlice(inst, "broadcasts", seq.broadcasts, { broadcastRows: data.displayBroadcasts ?? [] });
  } catch (err) {
    console.error("[display-engine] poll failed:", err);
  }
}


function ensureRemoteConnected(inst: EngineInstance) {
  if (inst.initialized || typeof window === "undefined") return;
  inst.initialized = true;
  inst.closed = false;
  if (isHarnessIdentity(inst.identity)) return;

  if (inst.identity.eventId) {
    const eventId = inst.identity.eventId;
    const channel = remoteClientFactory()
      .channel(`display-engine-sync:${eventId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "display_state", filter: `event_id=eq.${eventId}` }, () =>
        fetchDisplayStateSlice(inst, eventId)
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "display_registry", filter: `event_id=eq.${eventId}` }, () =>
        fetchRegistrySlice(inst, eventId)
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "display_broadcasts", filter: `event_id=eq.${eventId}` }, () =>
        fetchBroadcastsSlice(inst, eventId)
      );
    // Only subscribed when this instance actually has a display type —
    // Console instances (Operator, Displays, Broadcast Center) never read
    // engine.hold/engine.timer, so there's nothing for them to react to
    // here (and no display_type row to filter to in the first place).
    const displayType = inst.identity.displayType;
    if (displayType) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "display_type_state", filter: `event_id=eq.${eventId}` },
        () => fetchDisplayTypeStateSlice(inst, eventId)
      );
    }
    // Re-fetch every slice on (re)connect, not just rely on the next
    // change event — mirrors lib/store.tsx's identical fix for the same
    // gap. Realtime doesn't replay missed events across a genuine
    // disconnect, so without this, a mutation that lands anywhere in this
    // channel's tables (Hold/Timer/Registry/Broadcasts/speaker-ready)
    // while an authenticated instance (Console/Remote/an operator's own
    // display preview) is disconnected is never seen until something else
    // happens to change one of these rows again. Confirmed live (headed
    // Chromium + a real network partition, instrumented at the WebSocket
    // level): an eventId-identity Green Room instance left a stale
    // "not ready" state on screen indefinitely after speaker_ready was
    // toggled elsewhere while it was disconnected, until this SUBSCRIBED
    // handler re-fetched on reconnect. Note the precondition — the
    // underlying socket has to actually be detected as dropped first
    // (observed taking ~14-18s of real network loss before the client's
    // own retry logic surfaced a close/error event); a shorter blip that
    // never surfaces a disconnect at the WebSocket layer won't trigger
    // this path, same as it wouldn't reconnect at all. The token-identity
    // poll path (fetchRemoteSliceViaPoll, below) has no such floor — it
    // picked up the same change within one 2.5s poll cycle regardless of
    // blip length.
    // Every SUBSCRIBED refetches, the first one included. The hydrate snapshot
    // can predate the subscription, and Realtime does not replay a change made in
    // between, so a first-connect refetch is what closes the gap (KF-036.9).
    // Policy: refetchOnSubscribe in first-connect.ts, reproduced in its tests.
    inst.channel = channel;
    channel.subscribe((status: `${REALTIME_SUBSCRIBE_STATES}`) => {
      if (inst.closed) return;
      if (refetchOnSubscribe(status as ChannelStatus)) {
        fetchDisplayStateSlice(inst, eventId);
        fetchRegistrySlice(inst, eventId);
        fetchBroadcastsSlice(inst, eventId);
        if (displayType) fetchDisplayTypeStateSlice(inst, eventId);
      }
    });
  } else if (inst.identity.token) {
    const poll = () => fetchRemoteSliceViaPoll(inst);
    poll();
    inst.pollIntervalId = setInterval(poll, POLL_INTERVAL_MS);
  }
}

// ---------------------------------------------------------------------------
// Merge local + this instance's remote slice into the public
// DisplayEngineState shape.
// ---------------------------------------------------------------------------

function notify(inst: EngineInstance) {
  for (const listener of inst.listeners) listener();
}

function rebuild(inst: EngineInstance) {
  const sentRows = inst.remoteSlice.broadcastRows.filter((r) => r.status === "sent");
  inst.cachedState = {
    registry: inst.remoteSlice.registry,
    groups: localSlice.groups,
    timer: inst.remoteSlice.timer,
    hold: inst.remoteSlice.hold,
    broadcasts: {
      active: sentRows.filter((r) => r.dismissed_at === null).map(rowToMessage),
      scheduled: inst.remoteSlice.broadcastRows.filter((r) => r.status === "scheduled").map(rowToMessage),
      history: sentRows.slice(0, 200).map(rowToMessage),
      templates: localSlice.templates,
      favorites: localSlice.favorites,
      drafts: localSlice.drafts,
    },
    speakerReady: inst.remoteSlice.speakerReady,
  };
  notify(inst);
}

function rebuildAll() {
  for (const inst of instances.values()) rebuild(inst);
}

let transportStatus: TransportStatus = "idle";
const statusListeners = new Set<() => void>();

function notifyStatus() {
  for (const listener of statusListeners) listener();
}

// Same hydrate-inside-subscribe() pattern as lib/store.tsx — see that
// file's comment for why hydrating inside getSnapshot() alone doesn't
// reliably trigger a re-render.
function subscribe(inst: EngineInstance, callback: () => void): () => void {
  ensureLocalTransportConnected();
  ensureRemoteConnected(inst);
  inst.listeners.add(callback);

  if (!localHydrated) {
    localHydrated = true;
    const stored = readLocalFromStorage();
    if (JSON.stringify(stored) !== JSON.stringify(localSlice)) {
      localSlice = stored;
    }
  }
  if (!inst.remoteHydrated && inst.identity.eventId && !isHarnessIdentity(inst.identity)) {
    inst.remoteHydrated = true;
    fetchRemoteSliceViaSupabase(inst, inst.identity.eventId).then(callback);
  }
  rebuild(inst);

  return () => {
    inst.listeners.delete(callback);
    // Last listener gone: release the Realtime channel and the poll, and drop any
    // response still in flight (KF-036.9 cleanup).
    if (inst.listeners.size === 0) teardownRemote(inst);
  };
}

// A stable reference, not a fresh createInitialEngineState() call each
// time — useSyncExternalStore requires getServerSnapshot to return the
// same reference across calls when nothing changed, or React logs "should
// be cached to avoid an infinite loop" (same bug class as lib/use-sessions.ts
// hit earlier this session; caught here via live cross-browser testing).
const SERVER_SNAPSHOT: DisplayEngineState = createInitialEngineState();

function getServerSnapshot(): DisplayEngineState {
  return SERVER_SNAPSHOT;
}

function subscribeStatus(callback: () => void): () => void {
  ensureLocalTransportConnected();
  statusListeners.add(callback);
  return () => statusListeners.delete(callback);
}

function getStatusSnapshot(): TransportStatus {
  return transportStatus;
}

function getServerStatusSnapshot(): TransportStatus {
  return "idle";
}

async function postJson(url: string, body: unknown) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.error("[display-engine] POST failed:", url, res.status);
    return res;
  } catch (err) {
    console.error("[display-engine] POST failed:", url, err);
    return null;
  }
}

// Retries once on 409 — app/api/display-engine/timer/route.ts (the only
// route on this path with an optimistic-concurrency check today) returns
// that when timer_version changed between its read and write. Same
// reasoning as lib/store.tsx's sendAction: resending succeeds once the
// other write has landed, and a repeat conflict is vanishingly unlikely.
async function patchJson(url: string, body: unknown, attempt = 0): Promise<Response | null> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409 && attempt < 2) return patchJson(url, body, attempt + 1);
    if (!res.ok) console.error("[display-engine] PATCH failed:", url, res.status);
    return res;
  } catch (err) {
    console.error("[display-engine] PATCH failed:", url, err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Display registry actions — Supabase-backed
// ---------------------------------------------------------------------------

function registerDisplay(identity: DisplayEngineIdentity, input: { id: string; name: string; type: DisplayType; room?: string | null }) {
  return postJson("/api/display-engine/registry", {
    ...identityBody(identity),
    id: input.id,
    name: input.name,
    type: input.type,
    room: input.room ?? null,
    appVersion: BUILD_ID,
  });
}

function heartbeatDisplay(identity: DisplayEngineIdentity, id: string, latencyMs: number | null) {
  return postJson("/api/display-engine/registry", { ...identityBody(identity), id, latencyMs, appVersion: BUILD_ID });
}

/** Called by the screen itself, after it has cleared its content: the one place a display is recorded as retired. */
function confirmRetired(identity: DisplayEngineIdentity, id: string) {
  return postJson("/api/display-engine/registry", { ...identityBody(identity), id, retired: true });
}

function renameDisplay(identity: DisplayEngineIdentity, id: string, name: string) {
  return patchJson(`/api/display-engine/registry/${id}`, { ...identityBody(identity), name });
}

function assignDisplay(identity: DisplayEngineIdentity, id: string, patch: { type?: DisplayType; room?: string | null; profileId?: string | null }) {
  return patchJson(`/api/display-engine/registry/${id}`, { ...identityBody(identity), ...patch });
}

function removeDisplay(identity: DisplayEngineIdentity, id: string) {
  return fetch(`/api/display-engine/registry/${id}${identityQuery(identity)}`, { method: "DELETE" }).catch((err) =>
    console.error("[display-engine] removeDisplay failed:", err)
  );
}

function sendCommand(identity: DisplayEngineIdentity, id: string, command: DisplayCommand) {
  return patchJson(`/api/display-engine/registry/${id}`, { ...identityBody(identity), pendingCommand: command });
}

function clearCommand(identity: DisplayEngineIdentity, id: string) {
  return patchJson(`/api/display-engine/registry/${id}`, { ...identityBody(identity), pendingCommand: null });
}

// ---------------------------------------------------------------------------
// Groups — local only
// ---------------------------------------------------------------------------

function createGroup(name: string, displayIds: string[]): string {
  const id = newId("group");
  const group: DisplayGroup = { id, name, displayIds };
  commitLocal({ ...localSlice, groups: { ...localSlice.groups, [id]: group } });
  return id;
}

function updateGroup(id: string, patch: Partial<Omit<DisplayGroup, "id">>) {
  const existing = localSlice.groups[id];
  if (!existing) return;
  commitLocal({ ...localSlice, groups: { ...localSlice.groups, [id]: { ...existing, ...patch } } });
}

function deleteGroup(id: string) {
  const next = { ...localSlice.groups };
  delete next[id];
  commitLocal({ ...localSlice, groups: next });
}

// ---------------------------------------------------------------------------
// Timer engine actions — Supabase-backed
// ---------------------------------------------------------------------------

function setTimerMode(identity: DisplayEngineIdentity, mode: TimerMode) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "setMode", mode });
}

function setTimerSource(identity: DisplayEngineIdentity, source: "auto" | "manual") {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "setSource", source });
}

function startManualTimer(identity: DisplayEngineIdentity, durationSeconds: number) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "start", durationSeconds });
}

function pauseTimer(identity: DisplayEngineIdentity) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "pause" });
}

function resumeTimer(identity: DisplayEngineIdentity) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "resume" });
}

function resetTimer(identity: DisplayEngineIdentity) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "reset" });
}

function adjustTimer(identity: DisplayEngineIdentity, deltaSeconds: number) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "adjust", deltaSeconds });
}

function setTimerThresholds(identity: DisplayEngineIdentity, thresholds: TimerThresholds) {
  return patchJson("/api/display-engine/timer", { ...identityBody(identity), action: "setThresholds", thresholds });
}

// ---------------------------------------------------------------------------
// Hold mode — Supabase-backed
// ---------------------------------------------------------------------------

function activateHold(identity: DisplayEngineIdentity, input: { message: string; subMessage: string | null; continueClock: boolean }) {
  return patchJson("/api/display-engine/hold", { ...identityBody(identity), active: true, ...input });
}

function deactivateHold(identity: DisplayEngineIdentity) {
  return patchJson("/api/display-engine/hold", { ...identityBody(identity), active: false });
}

// ---------------------------------------------------------------------------
// Broadcast Center — active/scheduled/history Supabase-backed;
// templates/favorites/drafts stay local.
// ---------------------------------------------------------------------------

function sendBroadcast(identity: DisplayEngineIdentity, draft: BroadcastDraft) {
  return postJson("/api/display-engine/broadcasts", { ...identityBody(identity), draft });
}

function scheduleBroadcast(identity: DisplayEngineIdentity, draft: BroadcastDraft, scheduledFor: string) {
  return postJson("/api/display-engine/broadcasts", { ...identityBody(identity), draft, scheduledFor });
}

function cancelScheduled(identity: DisplayEngineIdentity, id: string) {
  return fetch(`/api/display-engine/broadcasts/${id}${identityQuery(identity)}`, { method: "DELETE" }).catch((err) =>
    console.error("[display-engine] cancelScheduled failed:", err)
  );
}

// Runs in whichever display-engine tab happens to have this module loaded
// — same "any open tab can process" model the rest of the store already
// relies on, now checked per-instance against that instance's own
// broadcastRows. A scheduled broadcast only fires once some tab notices it
// crossed its scheduledFor time; there is no server-side cron in this
// environment (Supabase pg_cron or a Vercel Cron Job would be needed to
// close this gap properly). Documented as a known limitation in
// docs/DISPLAY_ENGINE.md — carried forward from before this migration,
// not solved by it. Public display tabs can process this, but the server
// still verifies this instance's token/session maps to the broadcast's
// event before mutating anything.
function runSchedulerCheck(inst: EngineInstance) {
  if (inst.schedulerRunning || typeof window === "undefined") return;
  inst.schedulerRunning = true;
  const schedulerId = setInterval(() => {
    if (inst.accessDenied) {
      clearInterval(schedulerId);
      return;
    }
    const now = Date.now();
    const due = inst.remoteSlice.broadcastRows.filter(
      (r) => r.status === "scheduled" && r.scheduled_for && Date.parse(r.scheduled_for) <= now
    );
    for (const row of due) postJson(`/api/display-engine/broadcasts/${row.id}/promote`, identityBody(inst.identity));
  }, 5000);
}

function dismissBroadcast(identity: DisplayEngineIdentity, id: string) {
  // Harness identity: no network. Reports the same null a transport failure
  // produces, so the caller's real error path runs (see broadcast-overlay.tsx).
  if (isHarnessIdentity(identity)) return Promise.resolve(null);
  return postJson(`/api/display-engine/broadcasts/${id}/dismiss`, identityBody(identity));
}

function acknowledgeBroadcast(identity: DisplayEngineIdentity, id: string, displayId: string) {
  return postJson(`/api/display-engine/broadcasts/${id}/acknowledge`, { ...identityBody(identity), displayId });
}

function clearEmergencies(identity: DisplayEngineIdentity, inst: EngineInstance) {
  const active = inst.remoteSlice.broadcastRows.filter((r) => r.status === "sent" && r.dismissed_at === null && r.type === "emergency");
  return Promise.all(active.map((row) => dismissBroadcast(identity, row.id)));
}

function saveTemplate(name: string, draft: BroadcastDraft): string {
  const id = newId("template");
  const template: BroadcastTemplate = { id, name, draft };
  commitLocal({ ...localSlice, templates: [template, ...localSlice.templates] });
  return id;
}

function deleteTemplate(id: string) {
  commitLocal({
    ...localSlice,
    templates: localSlice.templates.filter((t) => t.id !== id),
    favorites: localSlice.favorites.filter((f) => f !== id),
  });
}

function toggleFavoriteTemplate(id: string) {
  const favorites = localSlice.favorites.includes(id)
    ? localSlice.favorites.filter((f) => f !== id)
    : [...localSlice.favorites, id];
  commitLocal({ ...localSlice, favorites });
}

function saveDraft(draft: BroadcastDraft) {
  commitLocal({ ...localSlice, drafts: [draft, ...localSlice.drafts].slice(0, 20) });
}

function deleteDraft(index: number) {
  commitLocal({ ...localSlice, drafts: localSlice.drafts.filter((_, i) => i !== index) });
}

// ---------------------------------------------------------------------------
// Speaker ready (Green Room) — Supabase-backed
// ---------------------------------------------------------------------------

function setSpeakerReady(identity: DisplayEngineIdentity, programId: string, ready: boolean) {
  return patchJson("/api/display-engine/speaker-ready", { ...identityBody(identity), programId, ready });
}

// ---------------------------------------------------------------------------
// Public hooks
// ---------------------------------------------------------------------------

export function useDisplayEngine() {
  const identity = useDisplayEngineIdentity();
  const inst = getInstance(identity);
  // subscribeFn/getSnapshotFn must be referentially stable across renders
  // for this same `inst` — an inline arrow function passed straight to
  // useSyncExternalStore is a *new* function every render, which forces
  // React to unsubscribe+resubscribe on every render. Combined with
  // subscribe() synchronously calling rebuild()/notify() (needed so a
  // brand-new instance renders its already-fetched state immediately
  // instead of waiting a tick), that resubscribe-every-render becomes a
  // genuine infinite loop — notify() triggers a re-render, which creates a
  // new subscribe closure, which resubscribes and notifies again. Caught
  // live via the browser ("Maximum update depth exceeded") while running
  // the multi-tenant isolation tests, not by tsc/lint/build, none of which
  // catch this class of bug.
  const subscribeFn = useMemo(() => (callback: () => void) => subscribe(inst, callback), [inst]);
  const getSnapshotFn = useMemo(() => () => inst.cachedState, [inst]);
  const state = useSyncExternalStore(subscribeFn, getSnapshotFn, getServerSnapshot);
  return {
    state,
    clientId,
    registerDisplay: whileAccessValid(inst, (input: { id: string; name: string; type: DisplayType; room?: string | null }) =>
      registerDisplay(identity, input)
    ),
    heartbeatDisplay: whileAccessValid(inst, (id: string, latencyMs: number | null) => heartbeatDisplay(identity, id, latencyMs)),
    renameDisplay: (id: string, name: string) => renameDisplay(identity, id, name),
    assignDisplay: (id: string, patch: { type?: DisplayType; room?: string | null; profileId?: string | null }) =>
      assignDisplay(identity, id, patch),
    removeDisplay: (id: string) => removeDisplay(identity, id),
    sendCommand: (id: string, command: DisplayCommand) => sendCommand(identity, id, command),
    clearCommand: (id: string) => clearCommand(identity, id),
    confirmRetired: (id: string) => confirmRetired(identity, id),
    createGroup,
    updateGroup,
    deleteGroup,
    setTimerMode: (mode: TimerMode) => setTimerMode(identity, mode),
    setTimerSource: (source: "auto" | "manual") => setTimerSource(identity, source),
    startManualTimer: (durationSeconds: number) => startManualTimer(identity, durationSeconds),
    pauseTimer: () => pauseTimer(identity),
    resumeTimer: () => resumeTimer(identity),
    resetTimer: () => resetTimer(identity),
    adjustTimer: (deltaSeconds: number) => adjustTimer(identity, deltaSeconds),
    setTimerThresholds: (thresholds: TimerThresholds) => setTimerThresholds(identity, thresholds),
    activateHold: (input: { message: string; subMessage: string | null; continueClock: boolean }) => activateHold(identity, input),
    deactivateHold: () => deactivateHold(identity),
    sendBroadcast: (draft: BroadcastDraft) => sendBroadcast(identity, draft),
    scheduleBroadcast: (draft: BroadcastDraft, scheduledFor: string) => scheduleBroadcast(identity, draft, scheduledFor),
    cancelScheduled: (id: string) => cancelScheduled(identity, id),
    dismissBroadcast: (id: string) => dismissBroadcast(identity, id),
    acknowledgeBroadcast: (id: string, displayId: string) => acknowledgeBroadcast(identity, id, displayId),
    clearEmergencies: () => clearEmergencies(identity, inst),
    saveTemplate,
    deleteTemplate,
    toggleFavoriteTemplate,
    saveDraft,
    deleteDraft,
    setSpeakerReady: (programId: string, ready: boolean) => setSpeakerReady(identity, programId, ready),
  };
}

export function useTransportStatus(): TransportStatus {
  return useSyncExternalStore(subscribeStatus, getStatusSnapshot, getServerStatusSnapshot);
}

// ---------------------------------------------------------------------------
// Dev-only rendered-evidence harness seam (not used by any product code path)
// ---------------------------------------------------------------------------
//
// /dev/components' catalog renders real canonical components with synthetic
// data — no auth, no live event (see that page's own header comment). Every
// other catalog entry can do that with plain props; BroadcastOverlay can't,
// since it reads all of its data from useDisplayEngine()/
// useDisplayEngineIdentity() rather than accepting it as props. This gives
// the catalog page exactly one seam to seed a synthetic active broadcast for
// a single reserved, obviously-fake identity — never a real eventId — so
// the Dismiss states (owner/non-owner/token) can be captured as real
// rendered browser evidence (Codex B005 prompt item 3) without creating or
// touching any live Supabase row. Guarded to only ever touch
// HARNESS_EVENT_ID's own module-scoped instance; throws otherwise.
export const HARNESS_EVENT_ID = "00000000-0000-0000-0000-000000000000";
export const HARNESS_TOKEN = "harness-token-not-a-real-share-link-0000";

export function isHarnessIdentity(identity: DisplayEngineIdentity): boolean {
  // Development/test only: in production the reserved sentinels are ordinary
  // identities, so product behavior is never altered by this seam (B005-S4).
  if (process.env.NODE_ENV === "production") return false;
  return identity.eventId === HARNESS_EVENT_ID || identity.token === HARNESS_TOKEN;
}

export function seedHarnessBroadcast(identity: DisplayEngineIdentity, row: Partial<BroadcastRow> & { id: string }) {
  if (!isHarnessIdentity(identity)) {
    throw new Error("seedHarnessBroadcast only operates on the reserved HARNESS_EVENT_ID/HARNESS_TOKEN identities — refusing to touch any other instance.");
  }
  const inst = getInstance(identity);
  const fullRow: BroadcastRow = {
    type: "info",
    title: "Harness broadcast",
    message: "Synthetic message for rendered-evidence capture.",
    icon: null,
    priority: 2,
    target: { kind: "all" },
    created_at: new Date().toISOString(),
    expires_at: null,
    duration_seconds: null,
    acknowledgement_required: false,
    persistent: false,
    acknowledged_by: [],
    scheduled_for: null,
    status: "sent",
    dismissed_at: null,
    ...row,
  };
  inst.remoteSlice = { ...inst.remoteSlice, broadcastRows: [fullRow] };
  rebuild(inst);
}

export function targetMatchesDisplay(target: BroadcastTarget, display: DisplayInstance, groups: Record<string, DisplayGroup>): boolean {
  switch (target.kind) {
    case "all":
      return true;
    case "type":
      return target.value === display.type;
    case "display":
      return target.value === display.id;
    case "group":
      return target.value ? (groups[target.value]?.displayIds.includes(display.id) ?? false) : false;
    default:
      return false;
  }
}

// Releases everything the remote path holds for an instance. Outstanding responses
// are dropped by the closed flag; the next subscribe starts a fresh channel and
// hydrate.
function teardownRemote(inst: EngineInstance) {
  inst.closed = true;
  if (inst.pollIntervalId !== undefined) {
    clearInterval(inst.pollIntervalId);
    inst.pollIntervalId = undefined;
  }
  if (inst.channel !== undefined) {
    remoteClientFactory().removeChannel(inst.channel as Parameters<ReturnType<typeof supabaseBrowser>["removeChannel"]>[0]);
    inst.channel = undefined;
  }
  inst.initialized = false;
  inst.remoteHydrated = false;
}

// Test seam for the real store logic (KF-036.9). Not used by product code.
export const __testing = {
  setRemoteClient(factory: () => ReturnType<typeof supabaseBrowser>) {
    remoteClientFactory = factory;
  },
  getInstance,
  subscribe,
  reset() {
    instances.clear();
  },
};
