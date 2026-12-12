"use client";

import { isEventAccessWithdrawn, ACCESS_WITHDRAWN_MESSAGE } from "./event-access";
import { useMemo, useSyncExternalStore } from "react";
import type { RealtimePostgresChangesPayload, REALTIME_SUBSCRIBE_STATES } from "@supabase/supabase-js";
import type { Alert, LiveState } from "./types";
import { supabaseBrowser, realtimeReady } from "./supabase/client";
import { getClientId } from "./client-id";
import { useEventId } from "./event-context";
import { classifyVersion } from "./realtime-gap";
import { degradedState } from "./degraded-policy";
import { recordSample } from "./live-budgets";
import { getLiveClock } from "./time-reference/use-live-clock";
import { LiveCommandClient, expectedFrom, type PlanCut, type Unresolved } from "./live-command-client";

// Live-state store — Supabase-backed, one row per event (see
// supabase/schema.sql's `live_state` table and docs/ARCHITECTURE.md's
// "State flow"). Used to be a single module-level singleton (one global
// event, one row, `id = 1`) — now a small per-eventId instance factory,
// memoized in `instances` below, since a browser tab only ever manages one
// event at a time (via /e/[eventId]/...) but the app itself can have many
// operators each running their own. Public shape (`start()`, `next()`, ...)
// is otherwise unchanged, including the Display Engine (`lib/display-engine/*`),
// which reads this same `useEventStore(eventId)`.
//
// Reads: hydrate once from Supabase, then stay current via Realtime,
// filtered server-side to this one event_id. Writes: PATCH
// app/api/live/route.ts, which applies the mutation and appends an
// activity_log row — the Realtime subscription is what brings the result
// back into this store, not the fetch response itself.

const initialState: LiveState = {
  activeSessionId: "",
  progressBySession: {},
  pausedAt: null,
  alert: null,
  notesOverrides: {},
  controllerId: null,
  controllerClaimedAt: null,
  itemActuals: {},
};

export type ConnectionStatus = "connected" | "reconnecting" | "disconnected";

interface LiveStateRow {
  active_session_id: string | null;
  paused_at: string | null;
  alert: Alert | null;
  progress_by_session: LiveState["progressBySession"];
  notes_overrides: LiveState["notesOverrides"];
  controller_id: string | null;
  controller_claimed_at: string | null;
  item_actuals: LiveState["itemActuals"];
  version?: number;
}

function mapRow(row: LiveStateRow): LiveState {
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

interface EventStoreInstance {
  eventId: string;
  cachedState: LiveState;
  connectionStatus: ConnectionStatus;
  /**
   * The browser already KNOWS it is offline (the window "offline" event, or navigator.onLine === false at start or at a press). This is
   * an immediate negative signal: commands stop at once, without waiting for Realtime or a read to fail. It is never a positive one:
   * the browser coming back online does not mark the show trusted (see markBrowserOnline).
   */
  browserOffline: boolean;
  /**
   * Set when the browser went offline and cleared only when the validated read that follows has been applied (and the browser is online).
   * It drives the visible half of the stop (disabled live actions): while the browser is offline AND until the screen is current again.
   * Other degraded causes (reconnecting, catching up after a missed change) keep their existing behaviour: buttons stay, a press is refused.
   */
  offlineHold: boolean;
  initialized: boolean;
  hydrating: boolean;
  listeners: Set<() => void>;
  connectionListeners: Set<() => void>;
  /** The HTTP status of the most recent sendAction() call, or null if it
   *  hasn't run yet or the fetch itself failed (network error, no status
   *  to report). Not reactive/rendered directly — a plain last-write field
   *  a caller reads synchronously right after awaiting the action, via
   *  getLastActionStatus() below, to pick an honest error message (e.g.
   *  403 = a stale role, not "something went wrong") without widening
   *  sendAction's own Promise<boolean> contract, which every existing
   *  caller already depends on. */
  lastActionStatus: number | null;
  /** KF-133/134/135: command identity, outcomes and unresolved commands for this event. */
  commands: LiveCommandClient;
  /** KF-255/256: the version this screen last applied, whether it is re-reading after a missed change, and why a refresh failed. */
  lastVersion: number | null;
  /**
   * RECOVERY (Batch 2 R1 F2). `lastVersion` is what this screen has APPLIED. `need` is what it must reach before it may call itself
   * current again: a version at least `minVersion` (a push showed the show is at least that far on) and, when no version is known (an
   * unversioned push, a reconnect), a read that STARTED after the need arose. Only a row that is actually applied can satisfy it; a
   * failed, older, missing or still-running read cannot. `catchingUp` is simply "need is set".
   */
  need: { minVersion: number; needFresh: boolean; seq: number } | null;
  seq: number;
  /** a re-read was asked for while one was running: run another when it ends, never drop the request */
  again: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryStep: number;
  /** Identity of the live-state read in flight (Batch 2 R2). A read that is no longer the current one is IGNORED when it finishes, however it finishes. */
  readId: number;
  readStartedAt: number;
  readTimer: ReturnType<typeof setTimeout> | null;
  readAbort: AbortController | null;
  /** When a person's Retry last started a read: Retry replaces a running read at most once per SUPERSEDE_AFTER_MS. */
  lastManualAt: number;
  catchingUp: boolean;
  refreshError: string | null;
  syncListeners: Set<() => void>;
  /** A command this screen REFUSED to send because it could not confirm the live state (KF-253). Nothing was sent or queued. */
  /** A Cut moved the show but the plan still holds the cue as active (Batch 2 R1 F3). Sticky until dismissed or fixed; never re-sent. */
  partialCut: (PlanCut & { reason: string }) | null;
  localRefusal: { kind: "rejected"; status: 0; code: "degraded"; message: string } | null;
}

const instances = new Map<string, EventStoreInstance>();

// The live RUN this screen believes it is driving (KF-133). Learned from the server (GET /runs, via the run card) and sent with
// every locked command so the server can refuse a press made against a different run. Unknown stays unknown: no id is sent.
const knownRunIds = new Map<string, string | null>();
export function setKnownRunId(eventId: string, runId: string | null) {
  knownRunIds.set(eventId, runId);
}
export function getKnownRunId(eventId: string): string | null {
  return knownRunIds.get(eventId) ?? null;
}
/** `expected` for a command, with the run this screen follows added for commands that act on a running show. */
function expectedWithRun(eventId: string, action: string, s: Parameters<typeof expectedFrom>[1]): Record<string, unknown> | undefined {
  const base = expectedFrom(action, s);
  const runId = getKnownRunId(eventId);
  if (!base || !runId || action === "start" || action === "selectSession") return base;
  return { ...base, runId };
}

function getInstance(eventId: string): EventStoreInstance {
  let inst = instances.get(eventId);
  if (!inst) {
    const created: EventStoreInstance = {
      eventId,
      cachedState: initialState,
      connectionStatus: "connected",
      browserOffline: typeof navigator !== "undefined" && navigator.onLine === false,
      offlineHold: typeof navigator !== "undefined" && navigator.onLine === false,
      initialized: false,
      hydrating: false,
      listeners: new Set(),
      connectionListeners: new Set(),
      lastActionStatus: null,
      commands: null as unknown as LiveCommandClient,
      lastVersion: null,
      need: null,
      seq: 0,
      again: false,
      retryTimer: null,
      retryStep: 0,
      readId: 0,
      readStartedAt: 0,
      readTimer: null,
      readAbort: null,
      lastManualAt: 0,
      catchingUp: false,
      refreshError: null,
      syncListeners: new Set(),
      partialCut: null,
      localRefusal: null,
    };
    created.commands = new LiveCommandClient({
      eventId,
      fetch: (input, init) => fetch(input, init),
      newId: () => crypto.randomUUID(),
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      // A server-confirmed row from a command answer. The client drops it when this tab has already seen a newer one.
      applyRow: (row) => {
        noteVersion(created, (row as { version?: unknown }).version);
        created.cachedState = mapRow(row as unknown as LiveStateRow);
        notify(created);
        resolveNeed(created, null); // a server-confirmed row that reaches the required version ends a versioned recovery
      },
    });
    instances.set(eventId, created);
    inst = created;
  }
  return inst;
}

/** Read right after awaiting a sendAction()-backed call (start/next/...)
 *  when its result was false, to distinguish "the server rejected this
 *  with a specific reason" (403 — a stale/changed role) from any other
 *  failure. See EventStoreInstance.lastActionStatus's own comment. */
export function getLastActionStatus(eventId: string): number | null {
  return instances.get(eventId)?.lastActionStatus ?? null;
}

function noteVersion(inst: EventStoreInstance, v: unknown) {
  if (typeof v === "number" && Number.isFinite(v) && (inst.lastVersion === null || v > inst.lastVersion)) inst.lastVersion = v;
}

function setSync(inst: EventStoreInstance, p: { catchingUp?: boolean; refreshError?: string | null }) {
  const c = p.catchingUp ?? inst.catchingUp;
  const e = p.refreshError === undefined ? inst.refreshError : p.refreshError;
  if (c === inst.catchingUp && e === inst.refreshError) return;
  inst.catchingUp = c;
  inst.refreshError = e;
  for (const l of inst.syncListeners) l();
}

function notify(inst: EventStoreInstance) {
  for (const listener of inst.listeners) listener();
}

function setConnectionStatus(inst: EventStoreInstance, next: ConnectionStatus) {
  if (inst.connectionStatus === next) return;
  inst.connectionStatus = next;
  for (const listener of inst.connectionListeners) listener();
}

/** The connection as far as COMMANDS are concerned: a browser that already knows it is offline is "disconnected" now. */
function effectiveConnection(inst: EventStoreInstance): ConnectionStatus {
  return inst.browserOffline ? "disconnected" : inst.connectionStatus;
}

const RETRY_MS = [1_000, 2_000, 5_000, 10_000];
/** The whole read (headers, body, parse) must finish in this long, or it is abandoned and the failure is said. */
const READ_TIMEOUT_MS = 8_000;
/** A reconnect may replace a running read only once it has been running this long; a person's Retry may replace one at most this often. Neither can start a storm of reads. */
const SUPERSEDE_AFTER_MS = 1_500;

/** A need arises (or grows): the screen is NOT current until a row meeting it has been applied. Needs only ever get stricter until cleared. */
function raiseNeed(inst: EventStoreInstance, n: { minVersion: number; needFresh: boolean }) {
  const prev = inst.need;
  inst.need = { minVersion: Math.max(prev?.minVersion ?? 0, n.minVersion), needFresh: (prev?.needFresh ?? false) || n.needFresh, seq: ++inst.seq };
  setSync(inst, { catchingUp: true });
}

/** Clear the need only if an APPLIED row satisfies it. `readStartSeq` is when the read that produced it began (null for a command answer). */
function resolveNeed(inst: EventStoreInstance, readStartSeq: number | null): boolean {
  const n = inst.need;
  if (!n) return true;
  // A read that completes while the browser STILL reports offline belongs to the offline period. It may well be valid data (it is applied
  // to the view like any other), but it cannot release the recovery requirement: recovery is released only by a read that started after the
  // browser came back online (markBrowserOnline raises a new requirement at that moment). This keeps the need, the visible hold and the
  // dispatch gate consistent: offlineHold is never left set with no requirement behind it, and the gate never opens early.
  if (inst.browserOffline) return false;
  if (inst.lastVersion === null || inst.lastVersion < n.minVersion) return false;
  if (n.needFresh && (readStartSeq === null || readStartSeq <= n.seq)) return false;
  inst.need = null;
  if (inst.retryTimer) clearTimeout(inst.retryTimer);
  inst.retryTimer = null;
  inst.retryStep = 0;
  setSync(inst, { catchingUp: false, refreshError: null });
  if (inst.offlineHold && !inst.browserOffline) {
    inst.offlineHold = false; // the validated read has been applied and the browser is online: the visible stop lifts
    for (const l of inst.connectionListeners) l();
  }
  return true;
}

function scheduleRetry(inst: EventStoreInstance) {
  if (!inst.need || inst.retryTimer || typeof window === "undefined") return;
  const delay = RETRY_MS[Math.min(inst.retryStep++, RETRY_MS.length - 1)];
  inst.retryTimer = setTimeout(() => {
    inst.retryTimer = null;
    void hydrate(inst);
  }, delay);
}

/**
 * The browser says it is offline. Commands stop immediately (effectiveConnection), and the screen is not current again until a read that
 * STARTS after this moment has been applied: whatever happened while offline is unknown, and a read that was already running (or hung)
 * from before cannot release it. Each further offline signal makes the need stricter again, so flapping can never loosen it.
 */
function markBrowserOffline(inst: EventStoreInstance) {
  const changed = !inst.browserOffline || !inst.offlineHold;
  inst.browserOffline = true;
  inst.offlineHold = true;
  raiseNeed(inst, { minVersion: inst.lastVersion ?? 0, needFresh: true });
  if (changed) for (const l of inst.connectionListeners) l();
}

/**
 * The browser says it is online again. That is NOT proof of anything: the need raised when it went offline stays, so commands stay
 * stopped until the existing validated read has been applied (the same bounded, superseding rules as every other re-read apply, so
 * flapping cannot start a storm of reads). Nothing that was refused while offline is replayed.
 */
function markBrowserOnline(inst: EventStoreInstance) {
  if (!inst.browserOffline) return;
  inst.browserOffline = false;
  // An explicit validated-freshness requirement made NOW: only a read that starts after this moment and is applied can satisfy it. Anything
  // from the offline period (running, hung, late, or already answered) cannot, and the requirement outlives a hung or failed online read.
  raiseNeed(inst, { minVersion: inst.lastVersion ?? 0, needFresh: true });
  for (const l of inst.connectionListeners) l();
  void hydrate(inst, { supersede: true });
}

/** Read the live state NOW (a person pressed Retry). Never resends anything; only re-reads, and may replace a read that has hung. */
export function retryRecovery(eventId: string) {
  const inst = instances.get(eventId);
  if (!inst) return;
  if (inst.retryTimer) clearTimeout(inst.retryTimer);
  inst.retryTimer = null;
  void hydrate(inst, { supersede: true, manual: true });
}

/** Give up on the read in flight: whatever it later returns (or never returns) is ignored. Does not touch the screen's state or the need. */
function abandonRead(inst: EventStoreInstance) {
  inst.readId++;
  if (inst.readTimer) clearTimeout(inst.readTimer);
  inst.readTimer = null;
  try {
    inst.readAbort?.abort();
  } catch {
    /* a transport that ignores abort is handled by the identity check */
  }
  inst.readAbort = null;
  inst.hydrating = false;
}

function runAgain(inst: EventStoreInstance) {
  if (inst.again) {
    inst.again = false;
    void hydrate(inst);
  }
}

async function hydrate(inst: EventStoreInstance, opts?: { supersede?: boolean; manual?: boolean }) {
  // A request while a read is running is REMEMBERED, not dropped: the running read started before whatever asked, so it may not be enough.
  // A manual retry or a reconnect may replace a read that has been running a while (it may be hung); a quick repeat only coalesces.
  if (inst.hydrating) {
    const now = Date.now();
    if (opts?.manual) {
      // A person's Retry replaces the running read (it may be hung) unless one of their presses already did within the last moment.
      if (now - inst.lastManualAt < SUPERSEDE_AFTER_MS) return;
      abandonRead(inst);
    } else if (opts?.supersede && now - inst.readStartedAt >= SUPERSEDE_AFTER_MS) {
      abandonRead(inst);
    } else {
      inst.again = true;
      return;
    }
  }
  if (opts?.manual) inst.lastManualAt = Date.now();
  inst.hydrating = true;
  inst.again = false; // anything asked for so far is covered by this read: it starts after the ask
  const id = ++inst.readId;
  inst.readStartedAt = Date.now();
  const startSeq = ++inst.seq;
  const ctrl = new AbortController();
  inst.readAbort = ctrl;
  const mine = () => inst.readId === id;
  inst.readTimer = setTimeout(() => {
    if (!mine()) return;
    // No answer in time. The read is abandoned (a late answer is ignored), the failure is said, commands stay stopped, and the next
    // attempt follows the usual backoff. The need is NOT cleared and nothing is applied.
    abandonRead(inst);
    setSync(inst, { refreshError: "The live state didn't answer in time. Showing the last state this screen received." });
    scheduleRetry(inst);
    runAgain(inst);
  }, READ_TIMEOUT_MS);
  try {
    let q = supabaseBrowser().from("live_state").select("*").eq("event_id", inst.eventId);
    // A transport that supports cancellation gets it; one that ignores it is still fenced by the read identity below.
    const withSignal = q as unknown as { abortSignal?: (s: AbortSignal) => typeof q };
    if (typeof withSignal.abortSignal === "function") q = withSignal.abortSignal(ctrl.signal);
    const { data, error } = await q.single();
    if (!mine()) return;
    if (error) throw error;
    if (!data) throw new Error("no live state returned");
    const applied = inst.commands.accepts((data as LiveStateRow).version);
    if (applied) {
      noteVersion(inst, (data as LiveStateRow).version);
      inst.cachedState = mapRow(data as LiveStateRow);
      notify(inst);
    }
    // A row that was REJECTED as older than what this screen already knows proves nothing about now: it cannot release a need (it
    // used to, because only the read's start time was checked). With no need set there is nothing to release, so the screen is simply fine.
    if (applied ? resolveNeed(inst, startSeq) : !inst.need) {
      setSync(inst, { refreshError: null });
    } else {
      // The read arrived but was NOT enough (older than the show is known to be, or started before the need): still not current.
      setSync(inst, { refreshError: "The live state is still catching up. Live commands stay stopped until this screen has the latest." });
      scheduleRetry(inst);
    }
  } catch (err) {
    if (!mine()) return;
    // A failed re-read never blanks what the screen already knows (KF-255): the last state stays, and the failure is SAID. If this screen
    // is catching up, it stays catching up and retries; commands stay stopped.
    console.error("[store] hydrate failed:", err);
    setSync(inst, { refreshError: "Couldn't refresh the live state. Showing the last state this screen received." });
    scheduleRetry(inst);
  } finally {
    if (mine()) {
      if (inst.readTimer) clearTimeout(inst.readTimer);
      inst.readTimer = null;
      inst.readAbort = null;
      inst.hydrating = false;
      runAgain(inst);
    }
  }
}

async function openLiveStateChannel(inst: EventStoreInstance) {
  // Must resolve before the first .subscribe() — a channel's initial join
  // fires immediately and does not wait for the realtime accessToken
  // callback, so subscribing before the signed-in session is attached
  // joins (silently) as anon and never self-corrects. See
  // lib/supabase/client.ts's realtimeReady() doc comment.
  await realtimeReady();
  let wasEverConnected = false;
  supabaseBrowser()
    .channel(`live-state-sync:${inst.eventId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "live_state", filter: `event_id=eq.${inst.eventId}` },
      (payload: RealtimePostgresChangesPayload<LiveStateRow>) => {
        // An older push that arrives after a newer answer must not roll the screen back. (Checked WITHOUT recording: a push that is
        // not going to be applied must not advance what this screen counts as seen.)
        if (!inst.commands.wouldAccept((payload.new as LiveStateRow).version)) return;
        // KF-262: how long this change took to reach THIS screen, judged against the shared server clock, and only while that clock is synced.
        try {
          const snap = getLiveClock().getSnapshot();
          const commit = Date.parse((payload as unknown as { commit_timestamp?: string }).commit_timestamp ?? "");
          if (snap.health === "synced" && Number.isFinite(commit)) {
            recordSample("observer-delay", Math.max(0, getLiveClock().now() - commit));
            if (snap.rttMs !== null) recordSample("clock-error", snap.rttMs / 2);
          }
        } catch {
          /* measurement must never affect the screen */
        }
        // Each write bumps the version by one: a jump means a change was missed. Don't show this row as current; recover first.
        const pushed = (payload.new as LiveStateRow).version;
        const verdict = classifyVersion(inst.lastVersion, pushed);
        if (verdict === "gap") {
          raiseNeed(inst, { minVersion: pushed as number, needFresh: false });
          void hydrate(inst);
          return;
        }
        if (verdict === "unversioned") {
          raiseNeed(inst, { minVersion: inst.lastVersion ?? 0, needFresh: true });
          void hydrate(inst);
          return;
        }
        if (verdict === "stale") return;
        if (!inst.commands.accepts(pushed)) return;
        noteVersion(inst, pushed);
        inst.cachedState = mapRow(payload.new as LiveStateRow);
        notify(inst);
        resolveNeed(inst, null);
      }
    )
    .subscribe((status: `${REALTIME_SUBSCRIBE_STATES}`) => {
      if (status === "SUBSCRIBED") {
        setConnectionStatus(inst, "connected");
        // Re-fetch on (re)connect, not just rely on the next change event —
        // closes the gap where updates that happened while the channel was
        // down are otherwise never seen until something else changes
        // live_state again.
        if (wasEverConnected) {
          // Whatever happened while the channel was down is unknown: the screen is not current until a read that STARTS now is applied.
          raiseNeed(inst, { minVersion: inst.lastVersion ?? 0, needFresh: true });
          void hydrate(inst, { supersede: true });
        }
        wasEverConnected = true;
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        setConnectionStatus(inst, "reconnecting");
      } else if (status === "CLOSED") {
        setConnectionStatus(inst, "disconnected");
      }
    });
}

function ensureBrowserListeners(inst: EventStoreInstance) {
  if (inst.initialized || typeof window === "undefined") return;
  inst.initialized = true;

  openLiveStateChannel(inst);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") hydrate(inst);
  });
  // The browser's own connectivity signal. Offline is trusted at once; online is only a reason to look again (markBrowserOnline).
  window.addEventListener("offline", () => markBrowserOffline(inst));
  window.addEventListener("online", () => markBrowserOnline(inst));
  if (typeof navigator !== "undefined" && navigator.onLine === false) markBrowserOffline(inst);
}

// Every command goes through the instance's LiveCommandClient (lib/live-command-client.ts):
// a command id chosen before the first attempt, what the operator was looking at, a deadline,
// and an outcome that keeps "the server refused" apart from "we do not know". It retries ONLY a
// version conflict (same command id, re-validated by the server) and never resends after an
// unknown outcome. The boolean contract every caller already uses is unchanged: true only when
// the server accepted the command. The server's answer (the full updated row) is applied here
// before this resolves, and dropped if this tab has already seen a newer version.
function sendAction(eventId: string, body: Record<string, unknown>): Promise<boolean> {
  const inst = getInstance(eventId);
  // Cleared first (PR #71): a call that never gets an answer reads null here, never an earlier call's status.
  inst.lastActionStatus = null;
  // R2: this browser has seen access to the event withdrawn: refuse here, send nothing.
  if (isEventAccessWithdrawn(eventId)) {
    inst.localRefusal = { kind: "rejected", status: 0, code: "degraded", message: ACCESS_WITHDRAWN_MESSAGE };
    notify(inst);
    return Promise.resolve(false);
  }
  // KF-252/253: while this screen cannot confirm the live state, a command is REFUSED here: not sent, not saved, not replayed later.
  // (The server refuses an unverifiable command too; this is the same rule stated early, with a visible reason.) Alerts, notes and
  // control actions are held to the same rule: nothing that changes the show goes out blind.
  // The browser's answer at the moment of the press counts even if no event reached this screen (it started offline, or the event was missed).
  if (typeof navigator !== "undefined") {
    if (navigator.onLine === false && !inst.browserOffline) markBrowserOffline(inst);
    else if (navigator.onLine === true && inst.browserOffline) markBrowserOnline(inst); // still stopped: the need raised when it went offline remains
  }
  const gate = degradedState({ connection: effectiveConnection(inst), liveKnown: inst.cachedState !== initialState, catchingUp: inst.catchingUp, authorityUnknown: false, unresolvedCommands: 0 });
  if (!gate.commandsAllowed) {
    inst.localRefusal = { kind: "rejected", status: 0, code: "degraded", message: `${gate.reasons.join(" ")} Nothing was sent, and nothing is saved to send later.` };
    inst.lastActionStatus = null;
    notify(inst);
    return Promise.resolve(false);
  }
  inst.localRefusal = null;
  const pressedAt = typeof performance !== "undefined" ? performance.now() : null;
  return inst.commands.send(body).then((ok) => {
    // KF-262: how long an ACCEPTED command took from press to confirmed answer (this screen's own stopwatch; nothing leaves the browser).
    const o = inst.commands.getLastOutcome();
    // The plan side of a Cut is its own fact: keep it visible until a person deals with it (it is never replayed by sending the Cut again).
    if (ok && o?.kind === "accepted" && o.cut) {
      inst.partialCut = o.cut.recorded ? null : { ...o.cut, reason: typeof body.reason === "string" ? body.reason : "" };
      notify(inst);
    }
    if (ok && pressedAt !== null && o?.kind === "accepted" && !o.noop && !o.replayed) recordSample("command-acceptance", performance.now() - pressedAt);
    inst.lastActionStatus = inst.commands.getLastStatus();
    notify(inst); // the answer may carry evidence status the screen shows
    if (!ok) console.error("[store] action not accepted:", body.action, inst.commands.getLastOutcome());
    return ok;
  });
}

/**
 * Was the last ACCEPTED command also RECORDED in the execution log? Acceptance and evidence are different facts (KF-141): the log is
 * best effort by design, so a command can be accepted and have no record. "unknown" until a command has been sent from this screen.
 */
export type ExecutionEvidence = "unknown" | "recorded" | "pending" | "not-installed" | "not-saved";
export function getExecutionEvidence(eventId: string): ExecutionEvidence {
  const o = instances.get(eventId)?.commands.getLastOutcome();
  if (!o || o.kind !== "accepted" || o.noop || !o.execution) return "unknown";
  return !o.execution.enabled ? "not-installed" : o.execution.pending ? "pending" : o.execution.recorded ? "recorded" : "not-saved";
}
export function useExecutionEvidence(): ExecutionEvidence {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.listeners.add(callback);
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  return useSyncExternalStore(subscribeFn, () => getExecutionEvidence(eventId), () => "unknown" as ExecutionEvidence);
}

/** The outcome of the most recent command on this event, for callers that need more than true/false. */
export function getLastActionOutcome(eventId: string) {
  const inst = instances.get(eventId);
  return inst?.localRefusal ?? inst?.commands.getLastOutcome() ?? null;
}

const EMPTY_UNRESOLVED: Unresolved[] = [];

/** The server's statement about atomic receipts (a hint: the server enforces it per command). */
export function setReceiptsHint(eventId: string, on: boolean) {
  getInstance(eventId).commands.setReceiptsHint(on);
}

/** Read-only handles on every unresolved command (outcome unknown). Never resends by itself; each action names its command. */
export function useUnresolvedCommands(): {
  list: Unresolved[];
  check: (commandId: string) => Promise<void>;
  sendAgain: (commandId: string) => Promise<boolean>;
  dismiss: (commandId: string) => void;
} {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const list = useSyncExternalStore(inst.commands.subscribe, inst.commands.getAllUnresolved, () => EMPTY_UNRESOLVED);
  return {
    list,
    check: (id) => inst.commands.check(id),
    sendAgain: (id) => inst.commands.sendAgain(id),
    dismiss: (id) => inst.commands.dismiss(id),
  };
}

/** True once the live row has been read at least once for this event. */
export function useLiveStateKnown(): boolean {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.listeners.add(callback);
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  return useSyncExternalStore(subscribeFn, () => inst.cachedState !== initialState, () => false);
}

export function useEventStore() {
  const eventId = useEventId();
  const inst = getInstance(eventId);

  // Memoized so the function identity passed to useSyncExternalStore stays
  // stable across renders for this same `inst` — an inline arrow function
  // here is a *new* reference every render, which forces an unnecessary
  // unsubscribe+resubscribe on every render (see lib/display-engine/
  // store.tsx's useDisplayEngine() for the concrete infinite-loop this
  // pattern caused there once subscribe also notified synchronously).
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      ensureBrowserListeners(inst);
      inst.listeners.add(callback);
      if (!inst.hydrating && inst.cachedState === initialState) {
        hydrate(inst).then(callback);
      }
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  const getSnapshotFn = useMemo(() => () => inst.cachedState, [inst]);

  const state = useSyncExternalStore(subscribeFn, getSnapshotFn, () => initialState);

  return {
    state,
    // `expected` is what THIS screen showed when the button was pressed (KF-133): the server refuses the
    // press if the show has since moved, instead of acting on a different cue.
    selectSession: (sessionId: string) => sendAction(eventId, { action: "selectSession", sessionId, clientId: getClientId(), expected: expectedFrom("selectSession", state) }),
    start: () => sendAction(eventId, { action: "start", clientId: getClientId(), expected: expectedWithRun(eventId, "start", state) }),
    next: (maxOrder: number) => sendAction(eventId, { action: "next", maxOrder, clientId: getClientId(), expected: expectedWithRun(eventId, "next", state) }),
    previous: (minOrder: number) => sendAction(eventId, { action: "previous", minOrder, clientId: getClientId(), expected: expectedWithRun(eventId, "previous", state) }),
    jumpTo: (order: number, maxOrder: number) =>
      sendAction(eventId, { action: "jumpTo", order, maxOrder, clientId: getClientId(), expected: expectedWithRun(eventId, "jumpTo", state) }),
    finish: (maxOrder: number) => sendAction(eventId, { action: "finish", maxOrder, clientId: getClientId(), expected: expectedWithRun(eventId, "finish", state) }),
    togglePause: () => sendAction(eventId, { action: "togglePause", clientId: getClientId(), expected: expectedWithRun(eventId, "togglePause", state) }),
    // Skip / Cut the NEXT cue, with a stated reason (KF-105/136). Same lease, expected-state and command-identity path as every
    // other locked command: this is not a second implementation of command semantics.
    skipCue: (reason: string) => sendAction(eventId, { action: "skipCue", reason, clientId: getClientId(), expected: expectedWithRun(eventId, "skipCue", state) }),
    cutCue: (reason: string) => sendAction(eventId, { action: "cutCue", reason, clientId: getClientId(), expected: expectedWithRun(eventId, "cutCue", state) }),
    // Signed whole seconds — positive gives the live item more time
    // remaining, negative takes time away. See app/api/live/route.ts's
    // "correctTimer" case for the exact startedAt-shift semantics; this is
    // a sequencing-lock-gated action like next/previous, not a separate
    // timer state.
    correctTimer: (deltaSeconds: number) => sendAction(eventId, { action: "correctTimer", deltaSeconds, clientId: getClientId(), expected: expectedWithRun(eventId, "correctTimer", state) }),
    setAlert: (alert: Alert) => sendAction(eventId, { action: "setAlert", alert }),
    dismissAlert: () => sendAction(eventId, { action: "dismissAlert" }),
    setNotes: (programId: string, notes: string) => sendAction(eventId, { action: "setNotes", programId, notes }),
    reset: () => sendAction(eventId, { action: "reset" }),
    resetSession: (sessionId: string) =>
      sendAction(eventId, { action: "resetSession", sessionId, clientId: getClientId() }),
    // Sequencing control lock — opt-in. `force` is only for an explicit
    // "Take Over" confirmation the UI shows when someone else already
    // holds it.
    // Taking a lease someone still holds needs a stated reason (the server enforces it and records it).
    claimControl: (force = false, reason?: string) => sendAction(eventId, { action: "claimControl", clientId: getClientId(), force, ...(reason ? { reason } : {}) }),
    releaseControl: () => sendAction(eventId, { action: "releaseControl", clientId: getClientId() }),
    // Ask the holder to hand over (advisory), and the holder's hand-over to the device that asked.
    requestControl: (reason?: string) => sendAction(eventId, { action: "requestControl", clientId: getClientId(), ...(reason ? { reason } : {}) }),
    handoffControl: (toClientId: string) => sendAction(eventId, { action: "handoffControl", clientId: getClientId(), toClientId }),
    renewControl: () => sendAction(eventId, { action: "renewControl", clientId: getClientId() }),
  };
}

/** KF-255/256: is this screen re-reading after a missed change, and did the last refresh fail (while the last state stays shown)? */
/** A Cut whose PLAN change did not stick: the show moved on, the cue is still active in the plan. */
export function usePartialCut(): { cut: (PlanCut & { reason: string }) | null; dismiss: () => void } {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.listeners.add(callback);
      return () => inst.listeners.delete(callback);
    },
    [inst]
  );
  const cut = useSyncExternalStore(subscribeFn, () => inst.partialCut, () => null);
  return { cut, dismiss: () => dismissPartialCut(eventId) };
}

export function dismissPartialCut(eventId: string) {
  const inst = instances.get(eventId);
  if (!inst) return;
  inst.partialCut = null;
  notify(inst);
}

export function useSyncHealth(): { catchingUp: boolean; refreshError: string | null; retry: () => void } {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.syncListeners.add(callback);
      return () => inst.syncListeners.delete(callback);
    },
    [inst]
  );
  const snap = useSyncExternalStore(subscribeFn, () => `${inst.catchingUp ? 1 : 0}|${inst.refreshError ?? ""}`, () => "0|");
  return { catchingUp: snap.startsWith("1"), refreshError: snap.slice(2) || null, retry: () => retryRecovery(eventId) };
}

/**
 * True from the moment the browser reports it is offline until the validated read after it has been applied. Run and Remote disable their
 * live actions with this (the store refuses a press in that period regardless of what the screen shows).
 */
export function useOfflineStopped(): boolean {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.connectionListeners.add(callback);
      return () => inst.connectionListeners.delete(callback);
    },
    [inst]
  );
  return useSyncExternalStore(subscribeFn, () => inst.browserOffline || inst.offlineHold, () => false);
}

export function useConnectionStatus(): ConnectionStatus {
  const eventId = useEventId();
  const inst = getInstance(eventId);
  const subscribeFn = useMemo(
    () => (callback: () => void) => {
      inst.connectionListeners.add(callback);
      return () => inst.connectionListeners.delete(callback);
    },
    [inst]
  );
  const getSnapshotFn = useMemo(() => () => effectiveConnection(inst), [inst]);
  return useSyncExternalStore(
    subscribeFn,
    getSnapshotFn,
    () => "connected" as ConnectionStatus
  );
}

/** Test seam only: lets a unit test drive the realtime channel and re-reads without a browser. Not used by the app. */
export const __storeTesting = { getInstance, openLiveStateChannel, hydrate, retryRecovery, sendAction, markBrowserOffline, markBrowserOnline, effectiveConnection };
