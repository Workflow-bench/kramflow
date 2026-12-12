// Read-only operational sync (KF-302, 303, 304, 306). A source system is the owner; KramFlow keeps local SNAPSHOTS and never writes back. The engine is pure apart from
// the transport and the clock it is given, so it can be exercised end to end with no network:
//  - pagination by cursor, resumable from a checkpoint, and a repeated cursor is an error (a source that never advances cannot loop us forever)
//  - bounded retries with backoff; HTTP 429 honours Retry-After (capped); a permanent failure is dead-lettered and the run stops there
//  - duplicates and out-of-order deliveries are harmless: a record is applied only if it is newer than what we hold
//  - deletions and archives at the source are RECORDED (the snapshot is marked), never silently hard-deleted
//  - "not seen in a complete resync" is flagged as missing at the source, never assumed deleted
export interface SourceRecord { id: string; version: number; updatedAt: string; deleted?: boolean; archived?: boolean; data: Record<string, unknown>; link?: string }
export interface Page { records: SourceRecord[]; nextCursor: string | null }
export type FetchResult = { kind: "ok"; page: Page } | { kind: "rate_limited"; retryAfterSeconds: number } | { kind: "error"; status: number; retryable: boolean; message: string };
export interface Transport { fetchPage(cursor: string | null, since: string | null): Promise<FetchResult> }

export interface Snapshot { id: string; version: number; updatedAt: string; deleted: boolean; archived: boolean; missingAtSource: boolean; data: Record<string, unknown>; link: string | null }
export interface DeadLetter { id: string; reason: string; at: string; recordId: string | null; attempts: number }
/** The scan in progress, saved with the state so a later invocation continues the SAME scan: its mode, the query basis it started with, every id it has seen so far and the newest update time. A scan with no cursor left is finished and is cleared. */
export interface ScanState { mode: "full" | "incremental"; since: string | null; seen: string[]; newest: string | null; /** Building a new copy for a changed source: the records so far belong to the new source only. */ rebuild: boolean; startedAt: string }
/** The last CONFIRMED copy of an earlier source/mapping, kept under its own provenance while a new copy is built. It is never mixed into the current one. */
export interface RetiredCopy { identity: string | null; copiedAt: string | null; retiredAt: string; path: string | null; snapshots: Record<string, Snapshot> }
export interface SyncState {
  checkpoint: string | null;
  cursor: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  snapshots: Record<string, Snapshot>;
  deadLetters: DeadLetter[];
  pending: number;
  /** Immutable identity of the data-producing setup that made `snapshots` (see sourceIdentity). Null on a copy saved before identities existed. */
  identity: string | null;
  scan: ScanState | null;
  retired: RetiredCopy | null;
}
export const emptyState = (): SyncState => ({ checkpoint: null, cursor: null, lastSuccessAt: null, lastAttemptAt: null, consecutiveFailures: 0, lastError: null, snapshots: {}, deadLetters: [], pending: 0, identity: null, scan: null, retired: null });

export interface ApplyReport { created: string[]; updated: string[]; ignoredStale: string[]; duplicates: string[]; deletedAtSource: string[]; archivedAtSource: string[]; invalid: string[] }
const validRecord = (r: SourceRecord) => typeof r?.id === "string" && r.id.length > 0 && r.id.length <= 200 && Number.isInteger(r.version) && r.version >= 0 && !Number.isNaN(Date.parse(r.updatedAt));
/** Apply a batch to the snapshots. Pure. Order inside the batch does not matter: the newest version of an id wins. */
export function applyRecords(snapshots: Record<string, Snapshot>, records: readonly SourceRecord[]): { snapshots: Record<string, Snapshot>; report: ApplyReport } {
  const out = { ...snapshots };
  const report: ApplyReport = { created: [], updated: [], ignoredStale: [], duplicates: [], deletedAtSource: [], archivedAtSource: [], invalid: [] };
  for (const r of records) {
    if (!validRecord(r)) { report.invalid.push(String((r as { id?: unknown })?.id ?? "?")); continue; }
    const have = out[r.id];
    // A record the source returns again is no longer missing at the source, even when its version did not change (Settings 06).
    if (have && r.version === have.version && r.updatedAt === have.updatedAt) { report.duplicates.push(r.id); if (have.missingAtSource) out[r.id] = { ...have, missingAtSource: false }; continue; }
    if (have && (r.version < have.version || (r.version === have.version && Date.parse(r.updatedAt) < Date.parse(have.updatedAt)))) { report.ignoredStale.push(r.id); continue; }
    out[r.id] = { id: r.id, version: r.version, updatedAt: r.updatedAt, deleted: r.deleted === true, archived: r.archived === true, missingAtSource: false, data: r.deleted ? have?.data ?? {} : r.data, link: r.link ?? have?.link ?? null };
    (have ? report.updated : report.created).push(r.id);
    if (r.deleted) report.deletedAtSource.push(r.id);
    else if (r.archived) report.archivedAtSource.push(r.id);
  }
  return { snapshots: out, report };
}

export interface RunOptions {
  maxPages?: number; maxAttemptsPerPage?: number; baseDelayMs?: number; maxRetryAfterSeconds?: number; sleep: (ms: number) => Promise<void>; now: () => number; fullResync?: boolean;
  /** The TOTAL time this run may take (all pages, retries and waits). When it is used up the run stops with a resumable checkpoint; it never starts another source request after the budget. */
  totalBudgetMs?: number;
  /** Called with the state after every `checkpointEvery` pages so progress can be saved under the run's own identity. Returning false means the run no longer owns the state: it stops and keeps nothing more. */
  onCheckpoint?: (state: SyncState) => Promise<boolean>; checkpointEvery?: number;
  /** Identity of the setup that produces this run's records. When it differs from the stored copy's, nothing of the stored copy is reused: the confirmed old copy is retired and a new copy is built by a full scan. */
  identity?: string; path?: string;
}
export interface RunResult { state: SyncState; pages: number; report: ApplyReport; outcome: "complete" | "partial" | "failed" | "rate_limited_out" | "superseded"; waitedMs: number;
  /** What kind of scan this invocation actually ran, and whether it continued an unfinished one (possibly of a different kind than requested) or began a rebuild for a changed source. */
  scanMode: "full" | "incremental"; resumed: boolean; requestedMode: "full" | "incremental"; rebuilt: boolean }
const iso = (ms: number) => new Date(ms).toISOString();

/** A copy is CONFIRMED when a run completed it: it has a success time and is not the partial start of a rebuild. Only a confirmed copy may be retired as "the last good copy of an earlier source". */
export const isConfirmed = (s: SyncState): boolean => s.lastSuccessAt !== null && !s.scan?.rebuild;

export async function runSync(transport: Transport, start: SyncState, o: RunOptions): Promise<RunResult> {
  const maxPages = o.maxPages ?? 200, maxTries = o.maxAttemptsPerPage ?? 4, base = o.baseDelayMs ?? 500, cap = (o.maxRetryAfterSeconds ?? 60) * 1000;
  const requestedMode: "full" | "incremental" = o.fullResync ? "full" : "incremental";
  const startIso = iso(o.now());
  let base0: SyncState = start;
  let rebuilt = false;
  // A different data-producing setup: nothing of the stored copy is reused (not its cursor, checkpoint, version namespace or provenance). The last CONFIRMED old copy is retired under its own identity; an unconfirmed partial rebuild of
  // yet another source is simply dropped. The new copy is built from nothing by a full scan.
  const hasStoredCopy = Object.keys(start.snapshots).length > 0 || start.cursor !== null || start.scan !== null || start.lastSuccessAt !== null;
  if (o.identity && start.identity !== null && start.identity !== o.identity && (hasStoredCopy || start.retired !== null)) {
    if (!hasStoredCopy) base0 = { ...start, identity: o.identity };
    else {
      const retire = isConfirmed(start) && Object.keys(start.snapshots).length > 0;
      rebuilt = true;
      base0 = { ...emptyState(), lastAttemptAt: start.lastAttemptAt, identity: o.identity, retired: retire ? { identity: start.identity, copiedAt: start.lastSuccessAt, retiredAt: startIso, path: null, snapshots: start.snapshots } : start.retired,
        scan: { mode: "full", since: null, seen: [], newest: null, rebuild: true, startedAt: startIso } };
    }
  } else if (o.identity && start.identity === null) base0 = { ...start, identity: o.identity };
  // Which scan runs: an unfinished one continues exactly as it began (same mode, same query basis, same seen ids); otherwise a new one starts in the requested mode.
  let scan: ScanState; let resumed = false;
  const cont = base0.scan !== null && (base0.cursor !== null || base0.scan.rebuild);
  if (cont) { scan = { ...base0.scan!, seen: [...base0.scan!.seen] }; resumed = base0.cursor !== null || base0.scan!.seen.length > 0; }
  else if (base0.cursor !== null && !o.fullResync) { scan = { mode: "incremental", since: base0.checkpoint, seen: [], newest: base0.checkpoint, rebuild: false, startedAt: startIso }; resumed = true; } // legacy: an unfinished copy saved before scans were recorded
  else scan = { mode: o.fullResync ? "full" : "incremental", since: o.fullResync ? null : base0.checkpoint, seen: [], newest: o.fullResync ? null : base0.checkpoint, rebuild: false, startedAt: startIso };
  let state: SyncState = { ...base0, lastAttemptAt: startIso, snapshots: { ...base0.snapshots }, deadLetters: [...base0.deadLetters], scan };
  const total: ApplyReport = { created: [], updated: [], ignoredStale: [], duplicates: [], deletedAtSource: [], archivedAtSource: [], invalid: [] };
  const seen = new Set<string>(scan.seen);
  let newest = scan.newest;
  let cursor = cont || (base0.cursor !== null && !o.fullResync) ? base0.cursor : null;
  const seenCursors = new Set<string>();
  let pages = 0, waited = 0;
  const startedAt = o.now(), budget = o.totalBudgetMs ?? Infinity;
  const overBudget = (extraMs = 0) => o.now() - startedAt + extraMs >= budget;
  const meta = { scanMode: scan.mode, resumed, requestedMode, rebuilt };
  /** The state to save when the scan is not finished: it carries the scan (mode, basis, seen ids, newest) so the next invocation continues it. A scan with nothing left to resume and no rebuild is dropped. */
  const unfinished = (st: SyncState, cur: string | null): SyncState => ({ ...st, cursor: cur, scan: cur !== null || scan.rebuild ? { ...scan, seen: [...seen], newest } : null });
  for (;;) {
    if (overBudget()) return { state: { ...unfinished(state, cursor), lastError: "Stopped at the time limit for one run; the next run continues from here." }, pages, report: total, outcome: "partial", waitedMs: waited, ...meta };
    if (pages >= maxPages) return { state: { ...unfinished(state, cursor), lastError: "Stopped after the page limit; the next run continues from here." }, pages, report: total, outcome: "partial", waitedMs: waited, ...meta };
    let res: FetchResult | null = null;
    for (let attempt = 1; attempt <= maxTries; attempt++) {
      res = await transport.fetchPage(cursor, scan.since);
      if (res.kind === "ok") break;
      if (res.kind === "error" && !res.retryable) break;
      if (attempt === maxTries) break;
      const wait = res.kind === "rate_limited" ? Math.min(cap, Math.max(0, res.retryAfterSeconds) * 1000) : base * 2 ** (attempt - 1);
      if (overBudget(wait)) break; // waiting would pass the run's total budget: stop here instead of sleeping past it
      waited += wait;
      await o.sleep(wait);
    }
    if (!res || res.kind !== "ok") {
      const reason = !res ? "no response" : res.kind === "rate_limited" ? "The source kept answering 'too many requests'." : res.message;
      const permanent = res?.kind === "error" && !res.retryable;
      state = { ...unfinished(state, cursor), consecutiveFailures: state.consecutiveFailures + 1, lastError: reason.slice(0, 300), deadLetters: permanent ? [...state.deadLetters, { id: `dl-${o.now()}`, reason: reason.slice(0, 300), at: iso(o.now()), recordId: null, attempts: 1 }] : state.deadLetters };
      return { state, pages, report: total, outcome: res?.kind === "rate_limited" ? "rate_limited_out" : "failed", waitedMs: waited, ...meta };
    }
    pages += 1;
    const applied = applyRecords(state.snapshots, res.page.records);
    state = { ...state, snapshots: applied.snapshots };
    for (const k of Object.keys(total) as (keyof ApplyReport)[]) total[k].push(...applied.report[k]);
    for (const r of res.page.records) { if (typeof r?.id === "string") seen.add(r.id); if (validRecord(r) && (!newest || Date.parse(r.updatedAt) > Date.parse(newest))) newest = r.updatedAt; }
    for (const id of applied.report.invalid) state.deadLetters.push({ id: `dl-${o.now()}-${id}`, reason: "A record without a usable id, version or time was skipped.", at: iso(o.now()), recordId: id, attempts: 1 });
    cursor = res.page.nextCursor;
    if (cursor === null) break;
    if (o.onCheckpoint && pages % (o.checkpointEvery ?? 5) === 0) {
      // Mid-run progress, saved only under this run's identity. The checkpoint is NOT advanced (only a complete run moves it); the cursor, the scan and the copied records are what resume.
      const keep = await o.onCheckpoint(unfinished(state, cursor));
      if (!keep) return { state: unfinished(state, cursor), pages, report: total, outcome: "superseded", waitedMs: waited, ...meta };
    }
    if (seenCursors.has(cursor)) { state = { ...unfinished(state, cursor), consecutiveFailures: state.consecutiveFailures + 1, lastError: "The source returned the same page cursor twice, so the run was stopped." }; return { state, pages, report: total, outcome: "failed", waitedMs: waited, ...meta }; }
    seenCursors.add(cursor);
  }
  // A COMPLETE full scan is the only thing that may say a record is missing at the source, judged against every id seen across ALL invocations of that scan; an incremental scan says nothing about records it did not return.
  if (scan.mode === "full") {
    const snaps = { ...state.snapshots };
    for (const [id, s] of Object.entries(snaps)) if (!seen.has(id) && !s.deleted) snaps[id] = { ...s, missingAtSource: true };
    state = { ...state, snapshots: snaps };
  }
  return { state: { ...state, checkpoint: newest, cursor: null, scan: null, lastSuccessAt: iso(o.now()), consecutiveFailures: 0, lastError: null }, pages, report: total, outcome: "complete", waitedMs: waited, ...meta };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
/** Strictly validate a stored state. `{}` (no keys at all) means "nothing stored yet" and is the empty state; anything else must be a complete, well-typed state or it is CORRUPT (never silently replaced). */
export function parseState(raw: unknown): { ok: true; state: SyncState; empty: boolean } | { ok: false; reason: string } {
  if (!isObj(raw)) return { ok: false, reason: "The stored copy is not an object." };
  if (Object.keys(raw).length === 0) return { ok: true, state: emptyState(), empty: true };
  const nullableIso = (v: unknown) => v === null || isIso(v);
  if (!(raw.checkpoint === null || typeof raw.checkpoint === "string") || !(raw.cursor === null || typeof raw.cursor === "string") || !nullableIso(raw.lastSuccessAt) || !nullableIso(raw.lastAttemptAt)) return { ok: false, reason: "The stored copy has an invalid checkpoint or time." };
  if (!Number.isInteger(raw.consecutiveFailures) || (raw.consecutiveFailures as number) < 0 || !(raw.lastError === null || typeof raw.lastError === "string") || !Number.isInteger(raw.pending) || (raw.pending as number) < 0) return { ok: false, reason: "The stored copy has invalid counters." };
  if (!isObj(raw.snapshots) || !Array.isArray(raw.deadLetters)) return { ok: false, reason: "The stored copy is missing its records." };
  const snaps: Record<string, Snapshot> = {};
  for (const [id, v] of Object.entries(raw.snapshots)) {
    if (!isObj(v) || v.id !== id || !Number.isInteger(v.version) || !isIso(v.updatedAt) || typeof v.deleted !== "boolean" || typeof v.archived !== "boolean" || typeof v.missingAtSource !== "boolean" || !isObj(v.data) || !(v.link === null || typeof v.link === "string")) return { ok: false, reason: "A stored record is not valid." };
    snaps[id] = v as unknown as Snapshot;
  }
  // Scan metadata added by Settings 06 R1. A copy saved before that has none of the three keys and stays valid (legacy); a key that IS present must be well-formed, never silently dropped.
  let identity: string | null = null, scan: ScanState | null = null, retired: RetiredCopy | null = null;
  if (raw.identity !== undefined) { if (!(raw.identity === null || (typeof raw.identity === "string" && raw.identity.length > 0 && raw.identity.length <= 100))) return { ok: false, reason: "The stored copy has an invalid source identity." }; identity = raw.identity as string | null; }
  if (raw.scan !== undefined && raw.scan !== null) {
    const sc = raw.scan;
    if (!isObj(sc) || (sc.mode !== "full" && sc.mode !== "incremental") || !(sc.since === null || typeof sc.since === "string") || !Array.isArray(sc.seen) || !sc.seen.every((x) => typeof x === "string") || !(sc.newest === null || typeof sc.newest === "string") || typeof sc.rebuild !== "boolean" || !isIso(sc.startedAt)) return { ok: false, reason: "The stored copy has an invalid scan in progress." };
    scan = { mode: sc.mode, since: sc.since as string | null, seen: sc.seen as string[], newest: sc.newest as string | null, rebuild: sc.rebuild, startedAt: sc.startedAt as string };
  }
  if (raw.retired !== undefined && raw.retired !== null) {
    const rt = raw.retired;
    if (!isObj(rt) || !(rt.identity === null || typeof rt.identity === "string") || !nullableIso(rt.copiedAt) || !isIso(rt.retiredAt) || !(rt.path === null || typeof rt.path === "string") || !isObj(rt.snapshots)) return { ok: false, reason: "The stored earlier copy is not valid." };
    const rs: Record<string, Snapshot> = {};
    for (const [id, v] of Object.entries(rt.snapshots)) {
      if (!isObj(v) || v.id !== id || !Number.isInteger(v.version) || !isIso(v.updatedAt) || typeof v.deleted !== "boolean" || typeof v.archived !== "boolean" || typeof v.missingAtSource !== "boolean" || !isObj(v.data) || !(v.link === null || typeof v.link === "string")) return { ok: false, reason: "A record of the stored earlier copy is not valid." };
      rs[id] = v as unknown as Snapshot;
    }
    retired = { identity: rt.identity as string | null, copiedAt: rt.copiedAt as string | null, retiredAt: rt.retiredAt as string, path: rt.path as string | null, snapshots: rs };
  }
  const dls: DeadLetter[] = [];
  for (const d of raw.deadLetters) {
    if (!isObj(d) || typeof d.id !== "string" || typeof d.reason !== "string" || !isIso(d.at) || !(d.recordId === null || typeof d.recordId === "string") || !Number.isInteger(d.attempts)) return { ok: false, reason: "A stored skipped-record entry is not valid." };
    dls.push(d as unknown as DeadLetter);
  }
  return { ok: true, empty: false, state: { checkpoint: raw.checkpoint as string | null, cursor: raw.cursor as string | null, lastSuccessAt: raw.lastSuccessAt as string | null, lastAttemptAt: raw.lastAttemptAt as string | null, consecutiveFailures: raw.consecutiveFailures as number, lastError: raw.lastError as string | null, snapshots: snaps, deadLetters: dls, pending: raw.pending as number, identity, scan, retired } };
}

export type Health = { status: "ok" | "stale" | "failing" | "never"; text: string; ageMinutes: number | null; pending: number; errors: number; nextAction: string };
/** Sync health for a person: last success, age, pending, errors, and the one thing to do. Never "ok" without a recorded success. */
export function syncHealth(s: SyncState, nowMs: number, staleAfterMinutes = 60): Health {
  const errors = s.deadLetters.length;
  if (s.scan?.rebuild) {
    const n = Object.keys(s.snapshots).length;
    return { status: s.consecutiveFailures > 0 ? "failing" : "never", text: `A new copy is being built for the changed setup (${n} record${n === 1 ? "" : "s"} so far).${s.consecutiveFailures > 0 && s.lastError ? ` The last attempt failed: ${s.lastError}` : ""} The earlier copy is kept and is labelled as earlier.`, ageMinutes: null, pending: s.pending, errors, nextAction: s.consecutiveFailures > 0 ? "Fix the cause shown, then copy again; the new copy continues where it stopped." : "Copy again to continue building the new copy." };
  }
  if (!s.lastSuccessAt) return { status: s.consecutiveFailures > 0 ? "failing" : "never", text: s.consecutiveFailures > 0 ? `Has not succeeded yet. ${s.lastError ?? ""}`.trim() : "Has never synced.", ageMinutes: null, pending: s.pending, errors, nextAction: s.consecutiveFailures > 0 ? "Check the connection settings, then run it again." : "Run the first sync." };
  const age = Math.max(0, Math.round((nowMs - Date.parse(s.lastSuccessAt)) / 60_000));
  if (s.consecutiveFailures > 0) return { status: "failing", text: `Last succeeded ${age} min ago; the last ${s.consecutiveFailures} attempt${s.consecutiveFailures === 1 ? "" : "s"} failed${s.lastError ? `: ${s.lastError}` : ""}`, ageMinutes: age, pending: s.pending, errors, nextAction: "Fix the cause shown, then run it again. What you see is as of the last success." };
  if (age > staleAfterMinutes) return { status: "stale", text: `Last succeeded ${age} min ago. What you see may be out of date.`, ageMinutes: age, pending: s.pending, errors, nextAction: "Run it again." };
  return { status: "ok", text: `Last succeeded ${age} min ago.`, ageMinutes: age, pending: s.pending, errors, nextAction: errors ? "Review the skipped records." : "Nothing to do." };
}
