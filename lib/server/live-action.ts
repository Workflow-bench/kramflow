// Canonical live-state mutation handler. Lives outside app/api/ because Next
// route modules may export only HTTP handlers and route config; the generated
// route type-check rejects other named exports (build failure found at 47f25f1).
// app/api/live/route.ts re-exports PATCH only.
import { NextResponse, after } from "next/server";
import { authenticateLive, authorizeTargets, type LiveAccess } from "@/lib/server/live-auth";
import { liveTargetsFor, capabilityForLiveAction } from "@/lib/domain/live-capabilities";
import { can } from "@/lib/domain/capabilities";
import { applyCueNote } from "@/lib/server/live-cue-note";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivity, logActivityAs } from "@/lib/server/activity-log";
import type { Alert } from "@/lib/types";
import { claimDetail, deviceLabel } from "@/lib/control-authority";
import { endLiveRun, getLatestEndedRun, getRunningRun, startLiveRun } from "@/lib/server/runs";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { casUpdateProgram } from "@/lib/server/program-write";
import { notEnabled } from "@/lib/server/db-errors";
import { appendRunEvents, withBudget, type RunEventContext } from "@/lib/server/run-log";
import { diffActuals, passedOver, type RunEventInput } from "@/lib/plan/execution-log";
import { fetchSessions } from "@/lib/data/sessions";
import { applyWithReceipt, commandPayloadHash, COMMAND_ID, readReceipt, receiptsEnabled } from "@/lib/server/live-command-receipts";

// Single PATCH endpoint for every live-state mutation (start/next/previous/
// jumpTo/finish/togglePause/setAlert/dismissAlert/setNotes/selectSession/
// reset). One endpoint rather than one route per action because they all
// share the same "read live_state, compute next state, write it back,
// append an activity_log row" shape — see lib/store.tsx for the client
// side of this, which subscribes to Realtime rather than reading this
// route's response body directly.

interface ItemActual {
  actualStart: string | null;
  actualEnd: string | null;
  /** One performance of the cue in this run (KF-142). A repeat arrival gets a NEW id; the earlier pass stays in the log. */
  occurrenceId?: string;
}

interface LiveStateRow {
  active_session_id: string | null;
  paused_at: string | null;
  alert: Alert | null;
  progress_by_session: Record<string, { currentOrder: number | null; startedAt: string | null }>;
  notes_overrides: Record<string, string>;
  item_actuals: Record<string, ItemActual>;
  version: number;
  controller_id: string | null;
  controller_claimed_at: string | null;
}

/** A verified caller of the canonical live mutation handler. HTTP callers
 * are authenticated below; trusted adapters may supply this only after they
 * have verified their own credential. */
export interface LiveActionActor {
  eventId: string;
  userId: string | null;
  actorName?: string;
}

// Sequencing actions are the ones that silently clobber another operator's
// state (Next clearing a Hold someone else just set). Alert/Notes stay
// unlocked and collaborative on purpose — they
// don't have the same "someone else's in-progress action gets erased"
// failure mode, and gating them too would make ordinary multi-operator use
// needlessly more locked-down than the bug this exists to fix.
const LOCKED_ACTIONS = new Set([
  "start",
  "next",
  "previous",
  "jumpTo",
  "finish",
  "togglePause",
  "selectSession",
  "reset",
  "resetSession",
  "correctTimer",
  "handoffControl",
  "skipCue",
  "cutCue",
]);

// "+30" reads as "give the live item 30 more seconds" — signed seconds
// formatted the same way the product already writes durations everywhere
// else (mm:ss), not raw "30s"/"-30s". Local to this route since nothing
// else needs to format a signed correction.
function formatSignedDuration(deltaSeconds: number): string {
  const sign = deltaSeconds < 0 ? "-" : "+";
  const abs = Math.abs(deltaSeconds);
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, "0")}`;
}

// A claim older than this is treated as abandoned — the controlling tab
// crashed, lost network, or was just closed without releasing — so it
// can't permanently lock the show. Comfortably longer than the ~15s
// heartbeat lib/store.tsx's controller renewal sends while held.
const CONTROLLER_STALE_MS = 45_000;

function isControllerActive(row: LiveStateRow): boolean {
  if (!row.controller_id || !row.controller_claimed_at) return false;
  return Date.now() - Date.parse(row.controller_claimed_at) < CONTROLLER_STALE_MS;
}

// What the operator was looking at when they pressed the button (KF-133). Optional for older
// callers; when present it is checked on the server against the row it just read, so a press made
// on a stale screen is refused instead of acting on a different cue. Never inferred from "latest state".
interface Expected {
  sessionId?: string | null;
  order?: number | null;
  paused?: boolean;
  /** The live RUN this screen believes it is driving (KF-133). Checked against the running run, and refused when it cannot be checked. */
  runId?: string | null;
}

function parseExpected(raw: unknown): Expected | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  const r = raw as Record<string, unknown>;
  const out: Expected = {};
  if ("sessionId" in r) {
    if (r.sessionId !== null && typeof r.sessionId !== "string") return "invalid";
    out.sessionId = r.sessionId as string | null;
  }
  if ("order" in r) {
    if (r.order !== null && !(typeof r.order === "number" && Number.isInteger(r.order))) return "invalid";
    out.order = r.order as number | null;
  }
  if ("paused" in r) {
    if (typeof r.paused !== "boolean") return "invalid";
    out.paused = r.paused;
  }
  if ("runId" in r) {
    if (r.runId !== null && !(typeof r.runId === "string" && COMMAND_ID.test(r.runId))) return "invalid";
    out.runId = r.runId as string | null;
  }
  return out;
}

function stateChanged(
  expected: Expected,
  current: { active_session_id: string | null; paused_at: string | null; progress_by_session: LiveStateRow["progress_by_session"] }
): boolean {
  if ("sessionId" in expected && (expected.sessionId ?? null) !== (current.active_session_id ?? null)) return true;
  if ("order" in expected) {
    const order = current.progress_by_session[current.active_session_id ?? ""]?.currentOrder ?? null;
    if ((expected.order ?? null) !== order) return true;
  }
  if ("paused" in expected && expected.paused !== !!current.paused_at) return true;
  return false;
}

/** How long the answer to a command waits for its execution record. Small on purpose (KF-257); see the comment where it is used. */
export const EXECUTION_WAIT_MS = 250;

/** What a Cut did to the PLAN, apart from moving the show. `why` is present only when it did not. */
/** Fail closed: a show-scoped note cannot be fenced against its cue without the prepared function. Nothing was written. */
function cueFenceUnavailable() {
  return NextResponse.json({ ok: false, code: "cue_fence_unavailable", error: "Notes for a single show can't be saved until the database update is installed. Ask the event owner." }, { status: 503 });
}

export interface PlanCutResult {
  recorded: boolean;
  programId: string;
  cueName: string | null;
  /** The reason is stored with the cancelled cue (false before the planning migration: it is then only in the run record). */
  reasonStored?: boolean;
  why?: "changed" | "error" | "missing";
}
const REASON_MIN = 3;
const REASON_MAX = 200;

// item_actuals is keyed by programs.id (stable across reorders), but every
// action here only ever knows a *position* (currentOrder, the caller's
// max/min/order args) — resolved here, against programs.sort_order, rather
// than threading program ids through every client call site (several of
// them, e.g. components/operator/jump-control.tsx, only ever have a
// hand-typed order number, never the Program row it resolves to).
// Live-start guard (Lane C). `start` writes progress for whatever session is
// active, so it must confirm that session is still a runnable session of this
// event: a deleted or foreign session is a 404, a malformed id is a 400, and a
// session with no items is a 409. Returns null when the start may proceed.
async function checkRunnableSession(
  supabase: ReturnType<typeof supabaseAdmin>,
  eventId: string,
  sessionId: string | null
): Promise<NextResponse | null> {
  if (!sessionId) return NextResponse.json({ ok: false, error: "Select a session before starting." }, { status: 409 });
  if (sessionId.length > 200 || sessionId.trim() !== sessionId) {
    return NextResponse.json({ ok: false, error: "Session id is malformed." }, { status: 400 });
  }
  const { data: sessionRow, error: sessionError } = await supabase
    .from("sessions")
    .select("id")
    .eq("id", sessionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (sessionError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!sessionRow) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
  // Next, Previous and Finish step through orders one at a time, so the stored
  // orders must be exactly 1..n: no zero, no gap, no duplicate (KF-007). Imports
  // produce that sequence, but console moves and deletes can break it later.
  // Refusing here keeps every started session traversable with no mutation.
  const { data: orderRows, error: programError } = await supabase
    .from("programs")
    .select("sort_order")
    .eq("event_id", eventId)
    .eq("session_id", sessionId);
  if (programError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  const orders = (orderRows ?? []).map((r: { sort_order: number }) => r.sort_order).sort((a: number, b: number) => a - b);
  const contiguous = orders.length > 0 && orders.every((order: number, i: number) => order === i + 1);
  if (!contiguous) {
    return NextResponse.json(
      { ok: false, error: "This session's items are not in order 1 to n. Renumber them, then start." },
      { status: 409 }
    );
  }
  return null;
}

// Authoritative item count for the active session, read from stored rows. The
// client's maxOrder is advisory; traversal bounds come from here (KF-007).
async function storedItemCount(
  supabase: ReturnType<typeof supabaseAdmin>,
  eventId: string,
  sessionId: string | null
): Promise<number | null> {
  if (!sessionId) return null;
  const { data, error } = await supabase
    .from("programs")
    .select("sort_order")
    .eq("event_id", eventId)
    .eq("session_id", sessionId);
  if (error || !data) return null;
  return data.length;
}

/** The ids of every cue of one show, read from the stored rows. Null when they cannot be read (the caller then clears nothing). */
async function sessionProgramIds(supabase: ReturnType<typeof supabaseAdmin>, eventId: string, sessionId: string | null): Promise<string[] | null> {
  if (!sessionId) return null;
  const { data, error } = await supabase.from("programs").select("id").eq("event_id", eventId).eq("session_id", sessionId);
  if (error || !data) return null;
  return (data as { id: string }[]).map((r) => r.id);
}

async function programIdAtOrder(
  supabase: ReturnType<typeof supabaseAdmin>,
  eventId: string,
  sessionId: string | null,
  order: number | null
): Promise<string | null> {
  if (!sessionId || order === null) return null;
  const { data } = await supabase
    .from("programs")
    .select("id")
    .eq("event_id", eventId)
    .eq("session_id", sessionId)
    .eq("sort_order", order)
    .maybeSingle();
  return data?.id ?? null;
}

// An item "becomes current" — overwrite actualStart, and clear any
// actualEnd left over from an earlier pass through the same item (it hasn't
// ended *this* pass yet). See live_state.item_actuals's column comment
// (migration-pilot-readiness-v2.sql) for the full semantics.
function withArrival(
  itemActuals: Record<string, ItemActual>,
  programId: string | null,
  now: string
): Record<string, ItemActual> {
  if (!programId) return itemActuals;
  return { ...itemActuals, [programId]: { actualStart: now, actualEnd: null, occurrenceId: crypto.randomUUID() } };
}

// Forward progress *away* from an item — stamp actualEnd, keep whatever
// actualStart this pass already recorded. Never called for previous/a
// backward jump.
function withDeparture(
  itemActuals: Record<string, ItemActual>,
  programId: string | null,
  now: string
): Record<string, ItemActual> {
  if (!programId) return itemActuals;
  const existing = itemActuals[programId];
  return { ...itemActuals, [programId]: { actualStart: existing?.actualStart ?? now, actualEnd: now, ...(existing?.occurrenceId ? { occurrenceId: existing.occurrenceId } : {}) } };
}

export async function runLiveAction(request: Request, trustedActor?: LiveActionActor) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const action = body.action;
  if (typeof action !== "string") {
    return NextResponse.json({ ok: false, error: "Missing action" }, { status: 400 });
  }

  const eventId = body.eventId;
  // Step 1: who is this (membership, grants). Capability is decided LATER, from the live row this very request will write against
  // (Batch 2 R1 F1): an earlier, separate read could name a different show by the time the write happens. A trusted adapter has
  // already authenticated its own credential.
  const auth: LiveActionActor | LiveAccess | NextResponse = trustedActor ?? (await authenticateLive(typeof eventId === "string" ? eventId : null));
  if (auth instanceof NextResponse) return auth;
  // A trusted adapter must not be able to reuse its authentication for a
  // different event by changing only the request body.
  if (auth.eventId !== eventId) return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });

  const supabase = supabaseAdmin();
  const { data: row, error: fetchError } = await supabase
    .from("live_state")
    .select("*")
    .eq("event_id", auth.eventId)
    .single();
  if (fetchError) {
    return NextResponse.json({ ok: false, error: fetchError.message }, { status: 500 });
  }
  const current = row as LiveStateRow;

  const activeProgress = () =>
    current.progress_by_session[current.active_session_id ?? ""] ?? { currentOrder: null, startedAt: null };

  const clientId = typeof body.clientId === "string" ? body.clientId : null;
  // A stable identity for ONE logical command, chosen by the sender before the first attempt and kept
  // across retries (KF-134). Optional: without it the route behaves as it always has.
  const commandId = body.commandId === undefined || body.commandId === null ? null : typeof body.commandId === "string" && COMMAND_ID.test(body.commandId) ? body.commandId.toLowerCase() : "invalid";
  if (commandId === "invalid") return NextResponse.json({ ok: false, code: "bad_command_id", error: "commandId must be a UUID." }, { status: 400 });
  const expected = parseExpected(body.expected);
  if (expected === "invalid") return NextResponse.json({ ok: false, code: "bad_expected", error: "expected is malformed." }, { status: 400 });

  // Idempotent path (gated; see lib/server/live-command-receipts.ts). Answered BEFORE the lease and
  // expected-state checks: a repeat of a command that already applied must be recognised as that
  // command, not refused because the show has meanwhile moved on.
  const actorKey = auth.userId ?? `integration:${"actorName" in auth && auth.actorName ? auth.actorName : "api"}`;
  // `requireReceipt` is transport metadata (not part of the command's identity): this command may ONLY be
  // applied atomically with its receipt, never by the ordinary write. The sender sets it on a command it may
  // later send again, so a later send-again cannot apply twice. Enforced here, per command, before any read
  // that could lead to a write; cached capability on the client is only a hint.
  const requireReceipt = body.requireReceipt === true;
  if (requireReceipt && commandId === null) {
    return NextResponse.json({ ok: false, code: "bad_command_id", error: "A command that requires a receipt needs a command id." }, { status: 400 });
  }
  const receiptsRefusal = () =>
    NextResponse.json(
      { ok: false, code: "receipts_required", error: "This request needs an atomic receipt and the server cannot keep one right now. This attempt was refused and wrote nothing; it says nothing about an earlier attempt of the same command." },
      { status: 409 }
    );
  const useReceipts = commandId !== null && receiptsEnabled();
  if (requireReceipt && !useReceipts) return receiptsRefusal();
  const payloadHash = useReceipts ? commandPayloadHash({ eventId: auth.eventId, actor: actorKey, clientId, action, body }) : null;
  if (useReceipts && commandId) {
    const found = await readReceipt(supabase, auth.eventId, commandId);
    if (found.kind === "found") {
      const r = found.receipt;
      if (r.actor === actorKey && r.clientId === clientId && r.action === action && r.payloadHash === payloadHash) {
        return NextResponse.json({ ok: true, replayed: true, receipt: { idempotent: true, commandId, appliedVersion: r.appliedVersion }, state: current });
      }
      return NextResponse.json({ ok: false, code: "command_id_reused", error: "That command id was already used for a different command." }, { status: 409 });
    }
    if (found.kind === "error") return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    if (found.kind === "unavailable" && requireReceipt) return receiptsRefusal();
  }

  // Step 2: authorize what this command actually changes, against the SAME row (`current`) the write below is guarded by. The cue a note
  // belongs to is read from the cue's own row. Replay of an already-applied command was answered above (same actor, same payload); a
  // command that has NOT applied is judged here, so a show-scoped member can never reach another show by naming it.
  // Batch 2 R2: a note's target is the cue's CURRENT show, which can change (planning editor) without touching live_state.version. For a
  // caller whose right depends on that show, the cue's identity, event, show and version are read here and then fenced inside the same
  // database transaction as the note write (apply_cue_note). A caller with the capability event-wide does not depend on the cue's show.
  let cueFence: { programId: string; sessionId: string; version: number } | null = null;
  if ("grants" in auth) {
    let cueShow: string | null = null;
    if (action === "setNotes" && typeof body.programId === "string") {
      const { data: cue, error: cueError } = await supabase.from("programs").select("session_id, version").eq("id", body.programId).eq("event_id", auth.eventId).maybeSingle();
      if (cueError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
      if (!cue) return NextResponse.json({ ok: false, error: "That cue isn't part of this event." }, { status: 404 });
      const c = cue as { session_id: string; version: number };
      cueShow = c.session_id;
      if (!can(auth.grants, capabilityForLiveAction(action), { kind: "event", id: auth.eventId })) {
        if (typeof c.version !== "number") return cueFenceUnavailable();
        cueFence = { programId: body.programId, sessionId: c.session_id, version: c.version };
      }
    }
    const denied = authorizeTargets(auth, action, liveTargetsFor(action, body, current.active_session_id, cueShow));
    if (denied) return denied;
  }

  // Enforced here, not just hinted at client-side — the client's own lock
  // check (components/operator/controls-panel.tsx) is a UX nicety so a
  // locked-out operator doesn't have to click-and-fail to find out; this is
  // what actually stops the R2-BUG-1 clobber if two operators' clicks land
  // close enough together to race past the client-side check.
  //
  // Requires an *active* claim by this exact clientId, not just "no one
  // else holds it" — an unclaimed lock previously let any sequencing
  // action through with nothing taken, which meant "Take Control" governed
  // nothing until a second operator showed up. Every locked action now
  // requires a real claim first, solo operator included.
  if (LOCKED_ACTIONS.has(action) && (!isControllerActive(current) || current.controller_id !== clientId)) {
    return NextResponse.json({ ok: false, error: "locked", controllerId: current.controller_id }, { status: 423 });
  }

  // The press was made on a screen that no longer matches the show: refuse, write nothing, say so.
  if (LOCKED_ACTIONS.has(action) && expected && stateChanged(expected, current)) {
    return NextResponse.json(
      { ok: false, code: "state_changed", error: "The show moved on since you pressed this. Check the screen, then press again.", state: current },
      { status: 409 }
    );
  }

  // Which RUN the screen believed it was driving (KF-133/253). Checked against the running live run for the active show. When
  // the screen names a run and the server cannot establish which run is live (the read failed, the table is gone), the command
  // is refused: an unverifiable context is not a verified one.
  if (LOCKED_ACTIONS.has(action) && expected && "runId" in expected && expected.runId) {
    const showNow = current.active_session_id;
    const live = showNow ? await getRunningRun(supabase, auth.eventId, showNow) : null;
    if (!live || !live.enabled || !live.ok) {
      return NextResponse.json({ ok: false, code: "context_unverifiable", error: "Couldn't confirm which run this screen is driving, so nothing was done. Check the screen, then try again.", state: current }, { status: 409 });
    }
    if (!live.value || live.value.id !== expected.runId) {
      return NextResponse.json({ ok: false, code: "state_changed", error: "This screen is following a different run than the one that is live now. Check the screen, then press again.", state: current }, { status: 409 });
    }
  }

  let patch: Partial<LiveStateRow> = {};
  let detail = "";
  // Side effects to do AFTER the command is accepted (best effort, never part of the acceptance).
  let skipped: { kind: "skip" | "cut"; programId: string | null; reason: string }[] = [];
  let forwardJump: { from: number; to: number; reason: string | null } | null = null;
  // KF-11: a command that moves the show off the finished position (Previous, Jump) is a recovery from Finish: the run that Finish ended stays as it is, and the recovery opens a new run.
  let recoveredFromFinish = false;
  // KF-12: the cue times of an earlier run, cleared when a new run starts; kept in the record of that start, never dropped.
  let clearedActuals: Record<string, ItemActual> | null = null;
  const reasonOf = (): string | null => {
    const r = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim() : "";
    return r ? r.slice(0, REASON_MAX) : null;
  };

  switch (action) {
    case "claimControl": {
      if (!clientId) return NextResponse.json({ ok: false }, { status: 400 });
      const force = body.force === true;
      const heldByOther = isControllerActive(current) && current.controller_id !== clientId;
      if (heldByOther && !force) {
        return NextResponse.json({ ok: false, error: "locked", controllerId: current.controller_id }, { status: 423 });
      }
      // Taking a live lease from someone who still holds it needs a stated reason, recorded with who
      // it was taken from. An abandoned lease (stale heartbeat) is claimed like a free one.
      let reason: string | null = null;
      if (heldByOther) {
        reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim() : "";
        if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
          return NextResponse.json(
            { ok: false, code: "reason_required", error: `Say why you are taking control (${REASON_MIN}–${REASON_MAX} characters).` },
            { status: 400 }
          );
        }
      }
      patch = { controller_id: clientId, controller_claimed_at: new Date().toISOString() };
      detail = claimDetail(heldByOther ? "Took control by takeover" : "Took control", clientId, { from: heldByOther ? current.controller_id : null, reason });
      break;
    }
    case "renewControl": {
      // Silent no-op if this tab doesn't (or no longer) hold the lock —
      // e.g. it raced with someone else's takeover — rather than a loud
      // failure for what's just a background heartbeat.
      if (!clientId || current.controller_id !== clientId) {
        return NextResponse.json({ ok: true, noop: true });
      }
      patch = { controller_claimed_at: new Date().toISOString() };
      break;
    }
    case "releaseControl": {
      if (!clientId || current.controller_id !== clientId) {
        return NextResponse.json({ ok: true, noop: true });
      }
      patch = { controller_id: null, controller_claimed_at: null };
      detail = claimDetail("Released control", clientId);
      break;
    }
    // Ask the current holder to hand over (KF-132). Advisory: it changes no live state and grants
    // nothing. It is an audit row the holder's screen turns into a prompt; the holder's own
    // handoffControl, or a takeover with a reason, is what moves the lease.
    case "requestControl": {
      if (!clientId || !auth.userId) return NextResponse.json({ ok: false }, { status: 400 });
      if (!isControllerActive(current) || current.controller_id === clientId) {
        return NextResponse.json({ ok: true, noop: true, reason: current.controller_id === clientId && isControllerActive(current) ? "you_hold_it" : "nobody_holds_it" });
      }
      const note = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim().slice(0, REASON_MAX) : "";
      await logActivityAs(supabase, auth.eventId, auth.userId, "requestControl", claimDetail(`Asked for control from ${deviceLabel(current.controller_id!)}${note ? `: ${note}` : ""}`, clientId));
      return NextResponse.json({ ok: true, requested: true });
    }
    // The holder hands the lease to the device that asked for it: one compare-and-swap, so the old
    // holder stops being able to command in the same write that makes the new holder current.
    case "handoffControl": {
      const to = typeof body.toClientId === "string" ? body.toClientId : null;
      if (!clientId) return NextResponse.json({ ok: false }, { status: 400 });
      if (!to || !/^op-[a-z0-9]{1,24}$/i.test(to)) return NextResponse.json({ ok: false, code: "bad_target", error: "toClientId is malformed." }, { status: 400 });
      // (the lease check above already refused anyone but the active holder)
      const { data: asked } = await supabase
        .from("activity_log")
        .select("detail, created_at")
        .eq("event_id", auth.eventId)
        .eq("action", "requestControl")
        .order("created_at", { ascending: false })
        .limit(20);
      const recent = (asked ?? []).some((r: { detail: string | null; created_at: string }) => (r.detail ?? "").includes(`[device ${to}]`) && Date.now() - Date.parse(r.created_at) < 5 * 60_000);
      if (!recent) {
        return NextResponse.json({ ok: false, code: "no_request", error: "That device has not asked for control (or asked too long ago)." }, { status: 409 });
      }
      patch = { controller_id: to, controller_claimed_at: new Date().toISOString() };
      detail = `${claimDetail(`Handed control to ${deviceLabel(to)}`, clientId)} [to ${to}]`;
      break;
    }
    case "selectSession": {
      const sessionId = body.sessionId;
      if (typeof sessionId !== "string") return NextResponse.json({ ok: false }, { status: 400 });
      const { data: sessionRow, error: sessionError } = await supabase
        .from("sessions")
        .select("id")
        .eq("id", sessionId)
        .eq("event_id", auth.eventId)
        .maybeSingle();
      if (sessionError) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
      if (!sessionRow) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
      patch = { active_session_id: sessionId, paused_at: null };
      detail = `Switched session`;
      break;
    }
    case "start": {
      const blocked = await checkRunnableSession(supabase, auth.eventId, current.active_session_id);
      if (blocked) return blocked;
      const now = new Date().toISOString();
      const landingId = await programIdAtOrder(supabase, auth.eventId, current.active_session_id, 1);
      // KF-12: a Start from "not live" (never started, reset, or finished) begins a NEW run, so the cue times an earlier run left behind must not count as this run's: they made the new run read
      // "Replaying an earlier item" and corrupted the remaining time and the timing report. A Start inside a live run (a repeated press) is not a new run and clears nothing. The cleared times are kept in the record of this start.
      let baseActuals = current.item_actuals ?? {};
      const { currentOrder: orderNow } = activeProgress();
      if (Object.keys(baseActuals).length > 0) {
        const total = orderNow === null ? null : await storedItemCount(supabase, auth.eventId, current.active_session_id);
        const notLive = orderNow === null || (total !== null && orderNow > total);
        if (notLive) {
          const ids = await sessionProgramIds(supabase, auth.eventId, current.active_session_id);
          if (ids) {
            const mine = new Set(ids);
            const kept: Record<string, ItemActual> = {};
            const dropped: Record<string, ItemActual> = {};
            for (const [programId, actual] of Object.entries(baseActuals)) (mine.has(programId) ? dropped : kept)[programId] = actual;
            if (Object.keys(dropped).length > 0) {
              clearedActuals = dropped;
              baseActuals = kept;
            }
          }
        }
      }
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { currentOrder: 1, startedAt: now },
        },
        paused_at: null,
        item_actuals: withArrival(baseActuals, landingId, now),
      };
      detail = "Started";
      break;
    }
    case "next": {
      if (typeof body.maxOrder !== "number") return NextResponse.json({ ok: false }, { status: 400 });
      const maxOrder = await storedItemCount(supabase, auth.eventId, current.active_session_id);
      if (maxOrder === null) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
      // A session with no stored items (empty, or foreign to this event) has no
      // traversal to advance through, so the request is refused and nothing is written.
      if (maxOrder === 0) return NextResponse.json({ ok: false, error: "This session has no items." }, { status: 409 });
      const { currentOrder } = activeProgress();
      if (currentOrder === null || currentOrder >= maxOrder) {
        return NextResponse.json({ ok: true, noop: true });
      }
      const now = new Date().toISOString();
      const [departureId, landingId] = await Promise.all([
        programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder),
        programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder + 1),
      ]);
      // An edit mid-session can leave a gap in the stored orders. Moving onto a
      // missing item would put live state on nothing, so the request is refused.
      if (landingId === null) {
        return NextResponse.json({ ok: false, error: "The next item is missing from this session." }, { status: 409 });
      }
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { currentOrder: currentOrder + 1, startedAt: now },
        },
        paused_at: null,
        item_actuals: withArrival(withDeparture(current.item_actuals, departureId, now), landingId, now),
      };
      detail = `Advanced to item ${currentOrder + 1}`;
      break;
    }
    case "previous": {
      const minOrder = body.minOrder;
      if (typeof minOrder !== "number") return NextResponse.json({ ok: false }, { status: 400 });
      const { currentOrder } = activeProgress();
      if (currentOrder === null || currentOrder <= minOrder) {
        return NextResponse.json({ ok: true, noop: true });
      }
      const now = new Date().toISOString();
      const storedTotal = await storedItemCount(supabase, auth.eventId, current.active_session_id);
      recoveredFromFinish = storedTotal !== null && currentOrder > storedTotal;
      const landingId = await programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder - 1);
      if (landingId === null) {
        return NextResponse.json({ ok: false, error: "The previous item is missing from this session." }, { status: 409 });
      }
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { currentOrder: currentOrder - 1, startedAt: now },
        },
        paused_at: null,
        // No departure write here — a rewind never stamps actualEnd on the
        // item being left. See withDeparture's doc comment.
        item_actuals: withArrival(current.item_actuals, landingId, now),
      };
      detail = `Went back to item ${currentOrder - 1}`;
      break;
    }
    case "jumpTo": {
      const order = body.order;
      if (typeof order !== "number" || typeof body.maxOrder !== "number") {
        return NextResponse.json({ ok: false }, { status: 400 });
      }
      const maxOrder = await storedItemCount(supabase, auth.eventId, current.active_session_id);
      if (maxOrder === null) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
      // A session with no stored items (empty, or foreign to this event) has no
      // traversal to advance through, so the request is refused and nothing is written.
      if (maxOrder === 0) return NextResponse.json({ ok: false, error: "This session has no items." }, { status: 409 });
      // Unlike next/previous (which no-op past a boundary a rapid double
      // click can legitimately reach), an out-of-range jump target is
      // invalid input, not a race — reject it outright rather than
      // clamping, matching what the Jump dialog's own client-side input
      // already restricts to (1..max).
      if (order < 1 || order > maxOrder) {
        return NextResponse.json({ ok: false, error: "order is out of range" }, { status: 400 });
      }
      const { currentOrder } = activeProgress();
      const now = new Date().toISOString();
      recoveredFromFinish = currentOrder !== null && currentOrder > maxOrder;
      const isForward = currentOrder !== null && order > currentOrder;
      const [departureId, landingId] = await Promise.all([
        isForward ? programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder) : Promise.resolve(null),
        programIdAtOrder(supabase, auth.eventId, current.active_session_id, order),
      ]);
      let itemActuals = current.item_actuals;
      if (isForward) itemActuals = withDeparture(itemActuals, departureId, now);
      itemActuals = withArrival(itemActuals, landingId, now);
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { currentOrder: order, startedAt: now },
        },
        paused_at: null,
        item_actuals: itemActuals,
      };
      detail = `Jumped to item ${order}`;
      // A forward jump passes cues without performing them: say so, with the reason if one was given (KF-142). Computed after
      // the write, from what had actually been performed in this run.
      if (isForward && currentOrder !== null) forwardJump = { from: currentOrder, to: order, reason: reasonOf() };
      break;
    }
    // Skip and Cut (KF-105/136): the NEXT cue is not performed in this run. Both move the show past it in one command, with a
    // stated reason; the passed cue gets no actual time, so the projection no longer counts its planned time.
    //   skipCue - an EXECUTION decision for this run only. The plan is untouched.
    //   cutCue  - the same movement, and the cue is also CANCELLED in the plan with the reason (recoverable: Reinstate).
    case "skipCue":
    case "cutCue": {
      const reason = reasonOf();
      if (!reason || reason.length < REASON_MIN) {
        return NextResponse.json({ ok: false, code: "reason_required", error: `Say why (${REASON_MIN}–${REASON_MAX} characters).` }, { status: 400 });
      }
      const maxOrder = await storedItemCount(supabase, auth.eventId, current.active_session_id);
      if (maxOrder === null) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
      const { currentOrder } = activeProgress();
      if (currentOrder === null || currentOrder >= maxOrder) {
        return NextResponse.json({ ok: false, code: "nothing_to_skip", error: "There is no next cue to skip." }, { status: 409 });
      }
      const now = new Date().toISOString();
      const [departureId, skippedId, landingId] = await Promise.all([
        programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder),
        programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder + 1),
        currentOrder + 2 <= maxOrder ? programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder + 2) : Promise.resolve(null),
      ]);
      const lastCue = currentOrder + 1 === maxOrder;
      if (skippedId === null || (!lastCue && landingId === null)) {
        return NextResponse.json({ ok: false, error: "The next item is missing from this session." }, { status: 409 });
      }
      const afterDeparture = withDeparture(current.item_actuals, departureId, now);
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: lastCue ? { currentOrder: maxOrder + 1, startedAt: null } : { currentOrder: currentOrder + 2, startedAt: now },
        },
        paused_at: null,
        item_actuals: lastCue ? afterDeparture : withArrival(afterDeparture, landingId, now),
      };
      skipped = [{ kind: action === "cutCue" ? "cut" : "skip", programId: skippedId, reason }];
      detail = `${action === "cutCue" ? "Cut" : "Skipped"} item ${currentOrder + 1}: ${reason}`;
      break;
    }
    case "finish": {
      if (typeof body.maxOrder !== "number") return NextResponse.json({ ok: false }, { status: 400 });
      const maxOrder = await storedItemCount(supabase, auth.eventId, current.active_session_id);
      if (maxOrder === null) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });
      // A session with no stored items (empty, or foreign to this event) has no
      // traversal to advance through, so the request is refused and nothing is written.
      if (maxOrder === 0) return NextResponse.json({ ok: false, error: "This session has no items." }, { status: 409 });
      const now = new Date().toISOString();
      const { currentOrder } = activeProgress();
      const departureId = await programIdAtOrder(supabase, auth.eventId, current.active_session_id, currentOrder);
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { currentOrder: maxOrder + 1, startedAt: null },
        },
        paused_at: null,
        item_actuals: withDeparture(current.item_actuals, departureId, now),
      };
      detail = "Finished session";
      break;
    }
    case "togglePause": {
      if (current.paused_at) {
        const pausedMs = Date.now() - Date.parse(current.paused_at);
        const progress = activeProgress();
        const shiftedStartedAt = progress.startedAt
          ? new Date(Date.parse(progress.startedAt) + pausedMs).toISOString()
          : null;
        patch = {
          progress_by_session: {
            ...current.progress_by_session,
            [current.active_session_id ?? ""]: { ...progress, startedAt: shiftedStartedAt },
          },
          paused_at: null,
        };
        detail = "Resumed";
      } else {
        patch = { paused_at: new Date().toISOString() };
        detail = "Hold started";
      }
      break;
    }
    case "correctTimer": {
      const deltaSeconds = body.deltaSeconds;
      if (
        typeof deltaSeconds !== "number" ||
        !Number.isFinite(deltaSeconds) ||
        !Number.isInteger(deltaSeconds) ||
        deltaSeconds === 0
      ) {
        return NextResponse.json({ ok: false, error: "deltaSeconds must be a non-zero whole number of seconds" }, { status: 400 });
      }
      const progress = activeProgress();
      if (progress.currentOrder === null || !progress.startedAt) {
        // Nothing live to correct — same shape as next/previous's own
        // no-op past a boundary, not an error (the control that reaches
        // here should already be hidden, but a stale client shouldn't 500).
        return NextResponse.json({ ok: true, noop: true });
      }
      // Same math as togglePause's own resume path above, just moving
      // startedAt by an operator-chosen amount instead of the pause
      // duration: a later startedAt means less elapsed, i.e. more time
      // remaining ("+"); an earlier startedAt means more elapsed, less
      // remaining ("-"). Clamped so the correction can never push
      // startedAt past "now" (or pausedAt while on Hold) — elapsed already
      // reads as max(0, ...) everywhere it's consumed (lib/use-countdown.ts,
      // lib/timing.ts), so an uncapped future startedAt would just sit
      // unused until real time caught up to it, which reads as "the
      // correction did nothing" rather than what actually happened.
      const referenceMs = current.paused_at ? Date.parse(current.paused_at) : Date.now();
      const correctedMs = Math.min(Date.parse(progress.startedAt) + deltaSeconds * 1000, referenceMs);
      patch = {
        progress_by_session: {
          ...current.progress_by_session,
          [current.active_session_id ?? ""]: { ...progress, startedAt: new Date(correctedMs).toISOString() },
        },
      };
      detail = `Corrected timer ${formatSignedDuration(deltaSeconds)}`;
      break;
    }
    case "setAlert": {
      const alert = body.alert as Alert | undefined;
      if (!alert || typeof alert.message !== "string") return NextResponse.json({ ok: false }, { status: 400 });
      patch = { alert };
      detail = `Alert: ${alert.message}`;
      break;
    }
    case "dismissAlert": {
      patch = { alert: null };
      detail = "Alert dismissed";
      break;
    }
    case "setNotes": {
      const programId = body.programId;
      const notes = body.notes;
      if (typeof programId !== "string" || typeof notes !== "string") {
        return NextResponse.json({ ok: false }, { status: 400 });
      }
      patch = { notes_overrides: { ...current.notes_overrides, [programId]: notes } };
      detail = "Notes updated";
      break;
    }
    case "reset": {
      patch = {
        active_session_id: current.active_session_id,
        progress_by_session: {},
        paused_at: null,
        alert: null,
        notes_overrides: {},
      };
      detail = "Reset";
      break;
    }
    // Session-scoped un-start — 2026-09 product-integrity pass. The
    // event-wide "reset" above was never reachable from any UI (verified
    // by grep — Presenter's own local timer Reset and Rehearsal's local
    // reset() share the label but never call this route) and, by design,
    // clears every session's progress/hold/alert/notes at once — verified
    // as a real gap during whole-rundown-projection testing, where
    // un-starting one test session had no way to avoid wiping every other
    // session's legitimate progress too.
    //
    // Scoped strictly to progress_by_session[sessionId] — removes that one
    // key, every other session's entry untouched. Deliberately does NOT
    // touch item_actuals: migration 20260909091738_pilot_readiness_v2.sql's own
    // column comment states this exactly ("a session/rehearsal-adjacent
    // reset on the real console does not erase real timing history") —
    // this is the same established principle, just applied at session
    // scope instead of event scope, not a new one. (KF-12: the times are kept
    // through the reset so the report can show them as history, but a later
    // Start is a NEW run and clears them, keeping what it cleared in the
    // record of that start; see the start case.) Deliberately does NOT
    // touch notes_overrides either — stage notes are operator-authored cue
    // annotations, not progress; keyed by program id, not session, so
    // "this session's notes" isn't even a well-defined subset without a
    // second query, and conflating "restart this session's sequence" with
    // "erase notes someone wrote" would be a real, unrelated side effect
    // (the existing event-wide reset already does this, but extending
    // that specific behavior wasn't asked for and isn't reused here).
    case "resetSession": {
      const sessionId = body.sessionId;
      if (typeof sessionId !== "string") return NextResponse.json({ ok: false }, { status: 400 });
      const { data: sessionRow, error: sessionError } = await supabase
        .from("sessions")
        .select("day_label, session_label")
        .eq("id", sessionId)
        .eq("event_id", auth.eventId)
        .maybeSingle();
      if (sessionError) return NextResponse.json({ ok: false, error: sessionError.message }, { status: 500 });
      if (!sessionRow) return NextResponse.json({ ok: false, error: "Session not found" }, { status: 404 });

      const remainingProgress = { ...current.progress_by_session };
      delete remainingProgress[sessionId];
      patch = { progress_by_session: remainingProgress };
      // paused_at/alert are event-wide singleton fields, not session-
      // scoped — only clear them when the session being reset is the one
      // that's actually active right now; otherwise they belong to
      // whichever OTHER session is live and must not be touched.
      if (current.active_session_id === sessionId) {
        patch.paused_at = null;
        patch.alert = null;
      }
      detail = `Reset progress for "${sessionRow.day_label} • ${sessionRow.session_label}"`;
      break;
    }
    default:
      return NextResponse.json({ ok: false, error: "Unknown action" }, { status: 400 });
  }

  // Optimistic concurrency: only write if `version` still matches what we
  // read at the top of this request. If another PATCH landed in between
  // (two near-simultaneous actions), this update() matches zero rows
  // instead of silently overwriting that other write — the client retries
  // once (lib/store.tsx's sendAction) rather than losing an update.
  //
  // select("*"), not select("version") — the write itself was already
  // atomic and correctly version-checked; the only gap was that this
  // route computed the authoritative next state and then threw it away,
  // so the initiating tab had nothing to apply except the boolean success
  // and had to wait for its own Realtime echo of the write it just made
  // (2026-09 blocker remediation: same-tab action acknowledgement). The
  // full updated row lets lib/store.tsx's sendAction apply it immediately
  // via the exact same mapRow() the Realtime handler already uses — one
  // mapping function, two places it gets called from, not two competing
  // implementations of "what does a live_state row mean."
  let updated: Record<string, unknown>[] | null = null;
  let receipt: { idempotent: boolean; commandId?: string; appliedVersion?: number; note?: string } | undefined;
  if (cueFence) {
    // The cue's show/version and the note are written in ONE transaction; a missing function refuses (nothing written), never a free-standing write.
    const r = await applyCueNote(supabase, {
      eventId: auth.eventId, programId: cueFence.programId, sessionId: cueFence.sessionId, programVersion: cueFence.version,
      expectedVersion: current.version, patch: patch as Record<string, unknown>,
      receipt: useReceipts && commandId && payloadHash ? { commandId, actor: actorKey, clientId, action, payloadHash } : null,
    });
    if (r.kind === "applied") {
      updated = [r.state];
      receipt = commandId ? (useReceipts ? { idempotent: true, commandId, appliedVersion: r.version } : { idempotent: false, commandId }) : undefined;
    } else if (r.kind === "replayed") {
      return NextResponse.json({ ok: true, replayed: true, receipt: { idempotent: true, commandId, appliedVersion: r.version }, state: r.state ?? current });
    } else if (r.kind === "conflict") {
      return NextResponse.json({ ok: false, code: "version_conflict", error: "The live state changed. Try again." }, { status: 409 });
    } else if (r.kind === "mismatch") {
      return NextResponse.json({ ok: false, code: "command_id_reused", error: "That command id was already used for a different command." }, { status: 409 });
    } else if (r.kind === "cue_changed") {
      return NextResponse.json({ ok: false, code: "cue_changed", error: "That cue changed while you were editing it. Reload and try again." }, { status: 409 });
    } else if (r.kind === "cue_missing") {
      return NextResponse.json({ ok: false, error: "That cue isn't part of this event." }, { status: 404 });
    } else if (r.kind === "unavailable") {
      return cueFenceUnavailable();
    } else {
      return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    }
  } else if (useReceipts && commandId && payloadHash) {
    // Receipt and compare-and-swap in ONE database call, so "this command id applied" and "the show
    // advanced" are a single fact.
    const r = await applyWithReceipt(supabase, { eventId: auth.eventId, commandId, actor: actorKey, clientId, action, payloadHash, expectedVersion: current.version, patch: patch as Record<string, unknown> });
    if (r.kind === "applied") {
      updated = [r.state];
      receipt = { idempotent: true, commandId, appliedVersion: r.version };
    } else if (r.kind === "replayed") {
      return NextResponse.json({ ok: true, replayed: true, receipt: { idempotent: true, commandId, appliedVersion: r.version }, state: r.state ?? current });
    } else if (r.kind === "conflict") {
      return NextResponse.json({ ok: false, code: "version_conflict", error: "The live state changed. Try again." }, { status: 409 });
    } else if (r.kind === "mismatch") {
      return NextResponse.json({ ok: false, code: "command_id_reused", error: "That command id was already used for a different command." }, { status: 409 });
    } else if (r.kind === "error") {
      return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
    } else if (requireReceipt) {
      // The function is not installed and this command may not use the ordinary write: refuse, nothing written.
      return receiptsRefusal();
    } else {
      // The function is not installed: the write below still works, and the answer says it is NOT idempotent.
      receipt = { idempotent: false, commandId, note: "receipts_unavailable" };
    }
  }
  if (!updated) {
    const { data, error: updateError } = await supabase
      .from("live_state")
      .update({ ...patch, version: current.version + 1 })
      .eq("event_id", auth.eventId)
      .eq("version", current.version)
      .select("*");
    if (updateError) {
      return NextResponse.json({ ok: false, error: updateError.message }, { status: 500 });
    }
    if (!data || data.length === 0) {
      return NextResponse.json({ ok: false, code: "version_conflict", error: "The live state changed. Try again." }, { status: 409 });
    }
    updated = data;
    if (commandId && !receipt) receipt = { idempotent: false, commandId };
  }

  // Inventory KF-016/KF-115: record the run this command starts or ends. Best effort BY DESIGN: a show must never fail to
  // start because a history row could not be written, so a failure here is reported in the answer (recorded:false),
  // never thrown and never retried into a second run. Without the prepared migration nothing is recorded (enabled:false).
  let run: { enabled: boolean; recorded: boolean; id?: string; basis?: unknown; created?: boolean } | undefined;
  // KF-11: the run THIS command's records belong to. A start or a recovery opens (or finds) the run; Finish and Reset session belong to the run they end, which stops being "running" in the same
  // step and so could not be found afterwards by looking for the running run (that is why they were stored with no run). It is not part of the answer.
  let recordRun: { id: string; basis?: unknown } | null = null;
  let continuesRunId: string | null = null;
  if (action === "start" || action === "finish" || action === "resetSession" || action === "reset" || recoveredFromFinish) {
    try {
      const showId = action === "resetSession" ? String(body.sessionId) : current.active_session_id;
      if ((action === "start" || recoveredFromFinish) && showId) {
        const sessions = await fetchSessions(supabase, auth.eventId); // contacts are not delivered (default): the run stores plan content only
        // A recovery names the run it continues (the one Finish ended) in the record of its command, read BEFORE the new run exists; that run is not changed.
        const endedBefore = recoveredFromFinish ? await getLatestEndedRun(supabase, auth.eventId, showId) : null;
        const r = await startLiveRun(supabase, { eventId: auth.eventId, showId, actor: { userId: auth.userId }, sessions });
        if (r.enabled && r.ok && r.value.created && endedBefore) continuesRunId = endedBefore;
        run = !r.enabled ? { enabled: false, recorded: false } : r.ok ? { enabled: true, recorded: true, id: r.value.run.id, basis: r.value.run.basis, created: r.value.created } : { enabled: true, recorded: false };
        if (r.enabled && r.ok) recordRun = { id: r.value.run.id, basis: r.value.run.basis };
      } else if (showId && action !== "reset") {
        const r = await endLiveRun(supabase, { eventId: auth.eventId, showId, state: action === "finish" ? "ended" : "aborted" });
        run = !r.enabled ? { enabled: false, recorded: false } : r.ok ? { enabled: true, recorded: r.value.ended } : { enabled: true, recorded: false };
        if (r.enabled && r.ok && r.value.run) recordRun = { id: r.value.run.id, basis: r.value.run.basis };
      } else if (action === "reset") {
        // An event-wide reset clears every session's position: every running run is aborted, never deleted.
        for (const sid of Object.keys(current.progress_by_session ?? {})) await endLiveRun(supabase, { eventId: auth.eventId, showId: sid, state: "aborted" });
      }
    } catch {
      run = { enabled: true, recorded: false };
    }
  }

  // The cue Cut also leaves the plan, with the reason, as a versioned write; Reinstate brings it back. Best effort AFTER the show
  // has moved: if it cannot be written the show has still passed the cue, and the answer says so.
  // The PLAN side of a Cut is its own result (Batch 2 R1 F3), separate from the live movement (accepted) and from the execution
  // record. It says which cue, whether the plan now holds it as cancelled, whether the reason was stored with it, and why not if not.
  // A repeat of this command (a receipt replay) never re-runs it: recovery is a separate, deliberate, version-checked cancel.
  let cut: PlanCutResult | undefined;
  if (action === "cutCue" && skipped[0]?.programId) {
    const programId = skipped[0].programId;
    try {
      const { data: prog } = await supabase.from("programs").select("id, name, version").eq("id", programId).eq("event_id", auth.eventId).maybeSingle();
      if (prog) {
        const version = (prog as { version: number }).version;
        const cueName = (prog as { name?: string }).name ?? null;
        const full = { status: "cut", cancelled_at: new Date().toISOString(), cancel_reason: skipped[0].reason };
        let w = await casUpdateProgram(supabase, { id: (prog as { id: string }).id, eventId: auth.eventId, version, patch: full });
        let reasonStored = true;
        if (w.kind === "error" && notEnabled(w.error)) {
          w = await casUpdateProgram(supabase, { id: (prog as { id: string }).id, eventId: auth.eventId, version, patch: { status: "cut" } });
          reasonStored = false; // before the planning migration the reason has no column: it stays in the run record only
        }
        cut = w.kind === "ok" ? { recorded: true, programId, cueName, reasonStored } : { recorded: false, programId, cueName, why: w.kind === "stale" ? "changed" : "error" };
      } else cut = { recorded: false, programId, cueName: null, why: "missing" };
    } catch {
      cut = { recorded: false, programId, cueName: null, why: "error" };
    }
  }

  // The execution record (KF-141/142). After acceptance, bounded, never part of it: a slow or missing log is reported, not waited for.
  let execution: { enabled: boolean; recorded: boolean | null; pending?: boolean } | undefined;
  if (detail && action !== "renewControl") {
    const writing: Promise<{ enabled: boolean; recorded: boolean | null; pending?: boolean }> = (
      (async () => {
        const after = updated![0] as unknown as LiveStateRow;
        const showId = (after.active_session_id ?? current.active_session_id) as string | null;
        const stateOf = (r: LiveStateRow) => ({ sessionId: r.active_session_id, order: r.progress_by_session?.[r.active_session_id ?? ""]?.currentOrder ?? null, paused: !!r.paused_at });
        const { data: cueRows } = showId ? await supabase.from("programs").select("id, name, sort_order").eq("event_id", auth.eventId).eq("session_id", showId) : { data: [] };
        const cues = ((cueRows ?? []) as { id: string; name: string; sort_order: number }[]).map((c) => ({ id: c.id, name: c.name, order: c.sort_order }));
        const names = Object.fromEntries(cues.map((c) => [c.id, c.name]));
        const events: RunEventInput[] = [
          { kind: "command", action, reason: reasonOf(), priorState: stateOf(current), resultState: stateOf(after), detail: { text: detail, version: after.version, ...(receipt ? { idempotent: receipt.idempotent } : {}), ...(recoveredFromFinish ? { recoveredFromFinish: true, ...(continuesRunId ? { continuesRunId } : {}) } : {}), ...(clearedActuals ? { clearedActuals } : {}) } },
          // When a start cleared an earlier run's times, the new arrival is the first of this run, not a repeat of the old one.
          ...diffActuals(clearedActuals ? Object.fromEntries(Object.entries(current.item_actuals ?? {}).filter(([k]) => !(k in clearedActuals!))) : current.item_actuals ?? {}, after.item_actuals ?? {}, names),
        ];
        for (const sk of skipped) events.push({ kind: sk.kind, action, programId: sk.programId, cueName: sk.programId ? names[sk.programId] ?? null : null, reason: sk.reason, detail: cut ? { planCancelRecorded: cut.recorded } : undefined });
        if (forwardJump) {
          for (const id of passedOver(forwardJump.from, forwardJump.to, cues, current.item_actuals ?? {})) events.push({ kind: "skip", action, programId: id, cueName: names[id] ?? null, reason: forwardJump.reason, detail: { via: "jump" } });
        }
        const runRef = recordRun ? { id: recordRun.id, basis: recordRun.basis as { kind?: string; issueId?: string; versionNumber?: number } | undefined } : null;
        let runId: string | null = runRef?.id ?? null;
        let basis = runRef?.basis;
        if (!runId && showId) {
          const live = await getRunningRun(supabase, auth.eventId, showId);
          if (live.enabled && live.ok && live.value) {
            runId = live.value.id;
            basis = live.value.basis;
          }
        }
        const ctx: RunEventContext = {
          eventId: auth.eventId,
          runId,
          issueId: basis?.kind === "issue" ? basis.issueId ?? null : null,
          issueVersion: basis?.kind === "issue" ? basis.versionNumber ?? null : null,
          actorUserId: auth.userId,
          actorName: ("actorName" in auth ? auth.actorName : undefined) ?? (auth.userId ? await getUserDisplayName(supabase, auth.userId).catch(() => null) : null),
          clientId,
          commandId,
          correlationId: typeof body.correlationId === "string" && COMMAND_ID.test(body.correlationId) ? body.correlationId.toLowerCase() : commandId,
        };
        const w = await appendRunEvents(supabase, ctx, events);
        return w.enabled ? { enabled: true, recorded: w.recorded } : { enabled: false, recorded: false };
      })().catch(() => ({ enabled: true, recorded: false }))
    );
    // The answer waits for the record only briefly (EXECUTION_WAIT_MS): typically a database insert is far quicker, so the answer
    // carries the real result; if it is slower, the answer says "pending" and the write is kept alive past the response. The
    // record is therefore NEVER on the acceptance path beyond that small bound, and a slow log can add at most that much (it is not
    // zero: a fast log still costs one insert's time before the answer; measured in lib/server/live-budgets.test.ts).
    execution = await withBudget(writing, EXECUTION_WAIT_MS, { enabled: true, recorded: null, pending: true });
    try {
      after(() => writing);
    } catch {
      /* not inside a request (tests, adapters): the promise simply finishes on its own */
    }
  }

  // renewControl's success path deliberately leaves `detail` empty — it's
  // a background heartbeat every ~15s while control is held, not a
  // meaningful audit event; logging it would spam the Activity feed
  // operators actually read with noise unrelated to the show itself.
  if (detail) {
    if (auth.userId) {
      await logActivityAs(supabase, auth.eventId, auth.userId, action, detail);
    } else {
      await logActivity(supabase, auth.eventId, action, detail, {
        userId: null,
        name: ("actorName" in auth ? auth.actorName : undefined) ?? "Integration API",
      });
    }
  }
  return NextResponse.json({ ok: true, state: updated[0], ...(receipt ? { receipt } : {}), ...(run ? { run } : {}), ...(cut ? { cut } : {}), ...(execution ? { execution } : {}) });
}
