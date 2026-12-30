import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RunEventInput, RunEventRow } from "@/lib/plan/execution-log";
import { notEnabled } from "./db-errors";

// Inventory KF-141: the append-only execution log (supabase/migrations/20261030090000_live_execution.sql).
//
// WRITING IS BEST EFFORT BY DESIGN and happens AFTER the command has been accepted: a cue must never fail to go because a
// history row could not be written, and a slow or missing log must not delay Go. The caller bounds the wait (withBudget) and
// reports the result in the answer (recorded: false), never throws and never retries into a second record. Without the
// prepared migration nothing is recorded ({ enabled: false }) - an honest "no log here", not an empty one.

export interface RunEventContext {
  eventId: string;
  runId: string | null;
  issueId: string | null;
  issueVersion: number | null;
  actorUserId: string | null;
  actorName: string | null;
  clientId: string | null;
  commandId: string | null;
  correlationId: string | null;
}

export type LogWrite = { enabled: false } | { enabled: true; recorded: boolean; count: number };

const COLUMNS =
  "id, seq, occurred_at, run_id, kind, action, occurrence_id, program_id, cue_name, actor_user_id, actor_name, client_id, command_id, correlation_id, prior_state, result_state, issue_id, issue_version, reason, department, note, corrects_event_id, detail";

export async function appendRunEvents(client: SupabaseClient, ctx: RunEventContext, events: RunEventInput[]): Promise<LogWrite> {
  if (events.length === 0) return { enabled: true, recorded: true, count: 0 };
  const rows = events.map((e) => ({
    event_id: ctx.eventId,
    run_id: ctx.runId,
    kind: e.kind,
    action: e.action ?? null,
    occurrence_id: e.occurrenceId ?? null,
    program_id: e.programId ?? null,
    cue_name: e.cueName ?? null,
    actor_user_id: ctx.actorUserId,
    actor_name: ctx.actorName,
    client_id: ctx.clientId,
    // The command id is stored on the COMMAND record only: the facts it caused share its correlation id, so a retried delivery
    // (same command id) is refused by the unique index on the command record and the rest is not logged a second time.
    command_id: e.kind === "command" || e.commandScoped ? ctx.commandId : null,
    correlation_id: ctx.correlationId ?? ctx.commandId,
    prior_state: e.priorState ?? null,
    result_state: e.resultState ?? null,
    issue_id: ctx.issueId,
    issue_version: ctx.issueVersion,
    reason: e.reason ?? null,
    department: e.department ?? null,
    note: e.note ?? null,
    corrects_event_id: e.correctsEventId ?? null,
    detail: e.detail ?? null,
  }));
  try {
    const { error } = await client.from("run_events").insert(rows);
    if (!error) return { enabled: true, recorded: true, count: rows.length };
    if (notEnabled(error)) return { enabled: false };
    // 23505: the same command was already logged (a retried delivery). Nothing new to say, and not a failure to record.
    if ((error as { code?: string }).code === "23505") return { enabled: true, recorded: true, count: 0 };
    return { enabled: true, recorded: false, count: 0 };
  } catch {
    return { enabled: true, recorded: false, count: 0 };
  }
}

export type LogRead = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; events: RunEventRow[] };

export async function readRunEvents(client: SupabaseClient, eventId: string, opts: { runId?: string | null; limit?: number } = {}): Promise<LogRead> {
  let q = client.from("run_events").select(COLUMNS).eq("event_id", eventId).order("seq", { ascending: false }).limit(Math.min(opts.limit ?? 200, 1000));
  if (opts.runId) q = q.eq("run_id", opts.runId);
  const { data, error } = await q;
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  const events = ((data ?? []) as Record<string, unknown>[]).map(mapRow).reverse();
  return { enabled: true, ok: true, events };
}

/**
 * The records of one run AND of the runs it continues. A recovery from Finish opens a new run and writes the run it continues in the detail of its first command (`continuesRunId`); the ended run is not touched. A report of "the run" must
 * show what the show really did, so it reads the chain: the earlier run's records first, then this run's. Bounded (hops) and cycle-safe; a link that cannot be read ends the chain and the result says so.
 */
export async function readRunChain(client: SupabaseClient, eventId: string, runId: string, opts: { limit?: number; hops?: number } = {}): Promise<LogRead & { chain: string[]; broken?: boolean }> {
  const limit = opts.limit ?? 1000;
  const first = await readRunEvents(client, eventId, { runId, limit });
  if (!first.enabled || !first.ok) return { ...first, chain: [runId] };
  let events = first.events;
  const chain = [runId];
  let from = first.events;
  for (let hop = 0; hop < (opts.hops ?? 8); hop++) {
    const link = from.find((e) => e.kind === "command" && typeof (e.detail as { continuesRunId?: unknown } | undefined)?.continuesRunId === "string");
    const prev = (link?.detail as { continuesRunId?: string } | undefined)?.continuesRunId;
    if (!prev || chain.includes(prev)) break;
    const r = await readRunEvents(client, eventId, { runId: prev, limit });
    if (!r.enabled || !r.ok) return { enabled: true, ok: true, events, chain, broken: true };
    chain.unshift(prev);
    events = [...r.events, ...events];
    from = r.events;
  }
  return { enabled: true, ok: true, events, chain };
}

function mapRow(r: Record<string, unknown>): RunEventRow {
  const s = (k: string) => (r[k] as string | null | undefined) ?? null;
  return {
    id: r.id as string,
    seq: Number(r.seq),
    occurredAt: r.occurred_at as string,
    runId: s("run_id"),
    kind: r.kind as RunEventRow["kind"],
    action: s("action") ?? undefined,
    occurrenceId: s("occurrence_id"),
    programId: s("program_id"),
    cueName: s("cue_name"),
    actorUserId: s("actor_user_id"),
    actorName: s("actor_name"),
    clientId: s("client_id"),
    commandId: s("command_id"),
    correlationId: s("correlation_id"),
    priorState: (r.prior_state as RunEventRow["priorState"]) ?? null,
    resultState: (r.result_state as RunEventRow["resultState"]) ?? null,
    issueId: s("issue_id"),
    issueVersion: (r.issue_version as number | null) ?? null,
    reason: s("reason"),
    department: s("department"),
    note: s("note"),
    correctsEventId: s("corrects_event_id"),
    detail: (r.detail as Record<string, unknown> | null) ?? undefined,
  };
}

/** Bound how long a best-effort side effect may hold up an answer. A slow log is reported as not recorded, never waited for. */
export function withBudget<T>(work: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  let handle: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((resolve) => {
    handle = setTimeout(() => resolve(onTimeout), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(handle));
}

/** The live run for whatever show is active right now: which run, and which issued version it follows. Unknown stays unknown. */
export async function currentRunContext(client: SupabaseClient, eventId: string): Promise<{ ok: true; showId: string | null; runId: string | null; issueId: string | null; issueVersion: number | null } | { ok: false }> {
  const { getRunningRun } = await import("./runs");
  const { data, error } = await client.from("live_state").select("active_session_id").eq("event_id", eventId).single();
  if (error || !data) return { ok: false };
  const showId = (data as { active_session_id: string | null }).active_session_id;
  if (!showId) return { ok: true, showId: null, runId: null, issueId: null, issueVersion: null };
  const run = await getRunningRun(client, eventId, showId);
  if (run.enabled && !run.ok) return { ok: false };
  const value = run.enabled && run.ok ? run.value : null;
  return { ok: true, showId, runId: value?.id ?? null, issueId: value?.basis.kind === "issue" ? value.basis.issueId : null, issueVersion: value?.basis.kind === "issue" ? value.basis.versionNumber : null };
}
