import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";
import { loadBinding } from "@/lib/server/connector-bindings";
import { egressGet, EgressRefused, realEgress, type EgressDeps } from "@/lib/server/egress";
import { dryRun, feedTransport, validateFeedSetup, MAX_RESPONSE_BYTES, type FeedConfig, type FeedDeps, type FeedSetup } from "@/lib/integrations/feed-adapter";
import { parseState, runSync, syncHealth, type Health, type RunResult, type SyncState } from "@/lib/integrations/sync";

type Row = Record<string, unknown>;
export type StateStatus = "ok" | "absent" | "corrupt";
export interface ConnectorView {
  id: string; label: string; enabled: boolean; archived: boolean; revision: number; host: string;
  /** The saved setup (no host, no secret: those live in the installed destination). */
  setup: FeedSetup;
  /** The destination this connection names is currently usable (installed and not revoked). */
  destination: "ok" | "not_installed" | "revoked" | "invalid" | "unavailable";
  health: Health; deadLetters: { reason: string; at: string }[]; records: number;
  /** Whether the copied records could be read: "corrupt" means the stored copy is damaged and is kept as it is (nothing replaced it). */
  stateStatus: StateStatus; stateProblem: string | null;
  /** When the copy was last committed by a sync (the connector's own clock, not this read's). */
  copiedAt: string | null;
  /** The copy was made under an earlier setup: its records were not reinterpreted by a later mapping. */
  copyFromEarlierSetup: boolean;
  /** A successful setup test that still matches the CURRENT saved setup, if any. */
  testedAt: string | null;
  /** The server's own verdict (its clock, the same 24-hour rule the database applies when turning on) that the passed test is still recent enough. Never derived from a browser clock. */
  testFresh: boolean;
  /** The last CONFIRMED copy of an earlier source/mapping that is kept while (or before) a new copy is built. Its records are never mixed into the current copy. */
  earlierCopy: { records: number; copiedAt: string | null } | null;
  /** A new copy is being built for a changed setup: how many records it holds so far. `records`/`copiedAt` above then describe the earlier copy. */
  rebuilding: { records: number } | null;
  /** A scan (full check or ordinary copy) was stopped part-way and the next copy continues it, not the other kind. */
  scanPending: "full" | "incremental" | null;
}
export const RUN_BUDGET_MS = 60_000;

/**
 * The immutable identity of what PRODUCES the copied data: the source host and path, the id/version/updated/deleted fields, the link template and the set of copied fields. It is NOT the name, the paused/on state or the revision number, so renaming or
 * pausing a connection never makes its copy an "earlier setup", while changing where or how records are read always does. Credentials are not part of it (rotating a secret does not change the source).
 */
export function sourceIdentity(p: { host: string; path: string; idField: string; versionField: string; updatedAtField: string; deletedField?: string | null; linkPath?: string | null; fields: readonly string[] }): string {
  const canon = JSON.stringify([p.host.toLowerCase(), p.path, p.idField, p.versionField, p.updatedAtField, p.deletedField ?? null, p.linkPath ?? null, [...new Set(p.fields)].sort()]);
  return `src1:${createHash("sha256").update(canon).digest("hex").slice(0, 32)}`;
}
export const identityOfConfig = (c: FeedConfig): string => {
  const u = new URL(c.url);
  const lp = c.linkTemplate ? c.linkTemplate.replace(`https://${u.hostname}`, "") : null;
  return sourceIdentity({ host: u.hostname, path: `${u.pathname}${u.search}`, idField: c.idField, versionField: c.versionField, updatedAtField: c.updatedAtField, deletedField: c.deletedField ?? null, linkPath: lp, fields: c.fields });
};
export const SETUP_TEST_MAX_AGE_SECONDS = 24 * 3600;

/** Real network access, built in ONE place so tests replace it. The address is resolved and checked, then connected to directly (see egress.ts). Secrets come from the server's environment by the reference the installed destination names and never leave it. */
export function depsWith(egress: EgressDeps): FeedDeps {
  return {
    fetch: async (url, init) => {
      const u = new URL(url);
      let r;
      try { r = await egressGet(egress, { host: u.hostname, path: `${u.pathname}${u.search}`, headers: init.headers, signal: init.signal, maxBytes: MAX_RESPONSE_BYTES }); }
      catch (e) { if (e instanceof EgressRefused && e.reason !== "all_failed") throw new Error("blocked_destination"); throw e; }
      return { status: r.status, headers: { get: (n: string) => r.headers[n.toLowerCase()] ?? null }, text: async () => r.body };
    },
    getSecret: (ref) => process.env[`KRAMFLOW_CONNECTOR_${ref}`] ?? null,
  };
}
export const realDeps = (): FeedDeps => depsWith(realEgress);
let depsFactory: () => FeedDeps = realDeps;
export const setDepsForTests = (f: (() => FeedDeps) | null) => { depsFactory = f ?? realDeps; };

export type LoadedConnector = { id: string; label: string; enabled: boolean; archived: boolean; revision: number; setup: FeedSetup };
export async function loadConnector(db: SupabaseClient, eventId: string, id: string): Promise<{ ok: true; row: LoadedConnector | null } | { ok: false; disabled: boolean }> {
  const { data, error } = await db.from("integration_connectors").select("id, label, enabled, config, revision, archived_at").eq("id", id).eq("event_id", eventId).maybeSingle();
  if (error) return { ok: false, disabled: notEnabled(error) };
  if (!data) return { ok: true, row: null };
  const r = data as Row;
  const v = validateFeedSetup(r.config);
  return v.ok ? { ok: true, row: { id: r.id as string, label: r.label as string, enabled: r.enabled === true, archived: !!r.archived_at, revision: Number(r.revision ?? 1), setup: v.value } } : { ok: true, row: null };
}
export type StateRead = { kind: "ok"; state: SyncState; version: number; configRevision: number | null; empty: boolean } | { kind: "absent" } | { kind: "corrupt"; reason: string } | { kind: "error" };
/** The stored copy of one connector. An absent row is "nothing stored yet"; a damaged one is CORRUPT; a failed read is an ERROR. None of the last two may ever be replaced by an empty copy. */
export async function loadStateChecked(db: SupabaseClient, id: string): Promise<StateRead> {
  const { data, error } = await db.from("integration_sync_state").select("state, version, config_revision").eq("connector_id", id).maybeSingle();
  if (error) return { kind: "error" };
  if (!data) return { kind: "absent" };
  const p = parseState((data as Row).state);
  return p.ok ? { kind: "ok", state: p.state, version: Number((data as Row).version ?? 0), configRevision: (data as Row).config_revision == null ? null : Number((data as Row).config_revision), empty: p.empty } : { kind: "corrupt", reason: p.reason };
}
export async function listConnectors(db: SupabaseClient, eventId: string, nowMs: number): Promise<{ enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; connectors: ConnectorView[] }> {
  const { data, error } = await db.from("integration_connectors").select("id, label, enabled, config, revision, archived_at").eq("event_id", eventId).order("created_at", { ascending: true });
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  const tests = await db.rpc("connector_test_status", { p_event: eventId });
  const testedAt = new Map<string, string>();
  if (!tests.error) for (const t of (tests.data ?? []) as Row[]) testedAt.set(String(t.connector_id), String(t.tested_at));
  const out: ConnectorView[] = [];
  for (const r of (data ?? []) as Row[]) {
    const st = await loadStateChecked(db, r.id as string);
    if (st.kind === "error") return { enabled: true, ok: false };
    const setup = validateFeedSetup(r.config);
    if (!setup.ok) continue; // a stored setup that no longer validates cannot be shown or run; it is not guessed at
    const b = await loadBinding(db, eventId, setup.value.binding);
    const empty = emptyViewState();
    const state = st.kind === "ok" ? st.state : empty;
    const ident = b.ok ? sourceIdentity({ host: b.dest.host, ...setup.value }) : null;
    const cv = copyView(state, ident, st.kind === "ok" ? st.configRevision : null, Number(r.revision ?? 1));
    const snaps = Object.keys(state.snapshots).length;
    const rebuild = state.scan?.rebuild === true;
    const earlier = cv.earlier;
    const records = Object.keys(cv.snapshots).length;
    const shown = cv;
    out.push({
      id: r.id as string, label: r.label as string, enabled: r.enabled === true, archived: !!r.archived_at, revision: Number(r.revision ?? 1),
      host: b.ok ? b.dest.host : "destination not installed", setup: setup.value, destination: b.ok ? "ok" : b.reason,
      health: st.kind === "corrupt" ? { status: "failing", text: "The stored copy could not be read, so it is left exactly as it is.", ageMinutes: null, pending: 0, errors: 0, nextAction: "An administrator needs to repair the stored copy; nothing was replaced." } : syncHealth(state, nowMs),
      deadLetters: state.deadLetters.slice(-10).map((d) => ({ reason: d.reason, at: d.at })), records,
      stateStatus: st.kind === "ok" ? "ok" : st.kind === "corrupt" ? "corrupt" : "absent", stateProblem: st.kind === "corrupt" ? st.reason : null,
      copiedAt: shown.copiedAt, copyFromEarlierSetup: earlier,
      testedAt: testedAt.get(r.id as string) ?? null,
      testFresh: testedAt.has(r.id as string) && nowMs - Date.parse(testedAt.get(r.id as string)!) <= SETUP_TEST_MAX_AGE_SECONDS * 1000,
      earlierCopy: earlier ? { records, copiedAt: shown.copiedAt } : null,
      rebuilding: rebuild ? { records: snaps } : null,
      scanPending: state.scan && !rebuild && state.cursor !== null ? state.scan.mode : null,
    });
  }
  return { enabled: true, ok: true, connectors: out };
}
import { emptyState } from "@/lib/integrations/sync";
/**
 * Which copy the page may call "the copy" right now, and whether it is from an earlier source/mapping. During a rebuild it is the last CONFIRMED earlier copy (the new one is not complete); otherwise the stored copy, which is "earlier" only when its
 * recorded source identity differs from the current one. A copy saved before identities existed can only be judged by the connection's revision (an older, coarser rule that applies to such copies alone).
 */
export function copyView(state: SyncState, ident: string | null, storedConfigRevision: number | null, revision: number): { snapshots: SyncState["snapshots"]; copiedAt: string | null; earlier: boolean; rebuilding: boolean } {
  if (state.scan?.rebuild) return { snapshots: state.retired?.snapshots ?? {}, copiedAt: state.retired?.copiedAt ?? null, earlier: state.retired !== null, rebuilding: true };
  const n = Object.keys(state.snapshots).length;
  const earlier = n > 0 && (state.identity !== null ? ident !== null && state.identity !== ident : storedConfigRevision !== null && storedConfigRevision !== revision);
  return { snapshots: state.snapshots, copiedAt: state.lastSuccessAt, earlier, rebuilding: false };
}
const emptyViewState = (): SyncState => emptyState();

export type RunOutcome =
  | { kind: "committed"; res: RunResult; version: number }
  | { kind: "refused"; status: "not_found" | "archived" | "off" | "stale" | "busy" | "rebuild_required" }
  | { kind: "corrupt"; reason: string }
  | { kind: "not_committed"; res: RunResult; why: "lost" | "expired" | "stale_version" | "stale_config" | "paused" | "archived" | "no_state" | "not_found" | "superseded" }
  | { kind: "commit_failed"; res: RunResult };
/**
 * One fenced run. The lease (connector_run_begin) is taken under a row lock and NO transaction is held while the source is read. The result is committed only by the run that still holds the lease, at the version it started from, for the same
 * connector revision, while the connection is on and not archived (connector_run_commit). A delayed old run therefore cannot replace a newer state, and a change of setup, pause or archive makes a run in flight unable to commit
 * (the source request is not cancelled; its result is simply not stored). A damaged stored copy is never replaced by an empty one. A fetched result is NOT a committed result: only `committed` means the copy was saved.
 */
export async function runConnector(db: SupabaseClient, eventId: string, c: { id: string; revision: number; config: FeedConfig }, o: { fullResync?: boolean; nowMs?: number; totalBudgetMs?: number; acceptRebuild?: boolean } = {}): Promise<RunOutcome> {
  const budget = o.totalBudgetMs ?? RUN_BUDGET_MS;
  const lease = Math.ceil(budget / 1000) + 30;
  const runId = crypto.randomUUID();
  const begun = await db.rpc("connector_run_begin", { p_id: c.id, p_event: eventId, p_run: runId, p_expected_revision: c.revision, p_lease_seconds: lease });
  const b = (begun.data ?? {}) as Row;
  if (begun.error || typeof b.status !== "string") return { kind: "refused", status: "not_found" };
  if (b.status !== "started") return { kind: "refused", status: b.status as "not_found" | "archived" | "off" | "stale" | "busy" };
  const parsed = parseState(b.state);
  if (parsed.ok && parsed.state.identity === null && Object.keys(parsed.state.snapshots).length > 0 && Number(b.config_revision) !== c.revision) parsed.state = { ...parsed.state, identity: "src1:unproven-earlier" }; // a copy from before identities, made under another revision: it cannot be proven to match this source, so it is kept as earlier and a new copy is built
  if (!parsed.ok) { await db.rpc("connector_run_abort", { p_id: c.id, p_run: runId }); return { kind: "corrupt", reason: parsed.reason }; }
  const ident = identityOfConfig(c.config);
  // A saved copy made by a DIFFERENT source or mapping is never reused or relabelled. Replacing it with a new copy is a deliberate full rebuild: the earlier confirmed copy is kept under its own provenance, but nothing starts until the caller says so.
  if (parsed.state.identity !== null && parsed.state.identity !== ident && (Object.keys(parsed.state.snapshots).length > 0 || parsed.state.scan !== null) && !o.acceptRebuild) { await db.rpc("connector_run_abort", { p_id: c.id, p_run: runId }); return { kind: "refused", status: "rebuild_required" }; }
  let version = Number(b.version ?? 0);
  const commit = async (state: SyncState, final: boolean) => db.rpc("connector_run_commit", { p_id: c.id, p_run: runId, p_expected_version: version, p_expected_revision: c.revision, p_state: state, p_final: final, p_lease_seconds: lease });
  let lastBad: string | null = null;
  const res = await runSync(feedTransport(c.config, depsFactory()), parsed.state, {
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2000))), now: () => o.nowMs ?? Date.now(), fullResync: o.fullResync, identity: ident, maxPages: 50, maxAttemptsPerPage: 3, totalBudgetMs: budget,
    onCheckpoint: async (st) => {
      const r = await commit(st, false);
      const d = (r.data ?? {}) as Row;
      if (!r.error && d.status === "committed") { version = Number(d.version); return true; }
      lastBad = String(d.status ?? "commit_failed");
      return false;
    },
  });
  if (res.outcome === "superseded") return { kind: "not_committed", res, why: (lastBad as never) ?? "lost" };
  const fin = await commit(res.state, true);
  const d = (fin.data ?? {}) as Row;
  if (fin.error || typeof d.status !== "string") { await db.rpc("connector_run_abort", { p_id: c.id, p_run: runId }); return { kind: "commit_failed", res }; }
  if (d.status === "committed") return { kind: "committed", res, version: Number(d.version) };
  return { kind: "not_committed", res, why: d.status as never };
}
export async function dryRunConfig(config: FeedConfig) { return dryRun(config, depsFactory()); }
/** Server-held evidence that this setup was tested for this event (the hash of the setup is computed in the database). */
export async function recordSetupTest(db: SupabaseClient, eventId: string, setup: FeedSetup, userId: string, records: number, hasMore: boolean): Promise<boolean> {
  const r = await db.rpc("connector_record_setup_test", { p_event: eventId, p_config: setup, p_user: userId, p_records: records, p_has_more: hasMore });
  return !r.error;
}
