// TEST SUPPORT. Never imported by app code.
//
// An in-memory live_state, activity log and receipts table that answers the queries
// lib/server/live-action.ts makes. apply_live_command follows the SAME rules as the prepared SQL function
// (supabase/migrations/20261028090000_live_command_receipts.sql); it is a model of that function, NOT proof
// about a database. Every read yields a macrotask, so two simulated clients can both read before either writes.

type Row = Record<string, unknown>;

export interface FakeDb {
  live: Row;
  activity: { event_id: string; action: string; detail: string | null; actor_name: string | null; created_at: string }[];
  receipts: Map<string, { actor: string; client_id: string | null; action: string; payload_hash: string; applied_version: number }>;
  rpcMissing: boolean;
  /** The receipts table (read path) is missing, as before the migration is applied. */
  receiptsTableMissing: boolean;
  /** Awaited after a live_state read: lets a test hold one request between its read and its write. */
  gate: (() => Promise<void>) | null;
  /** Execution log (run_events) and runs, modelled. Off by default: the tables are "not installed", as before the migration. */
  runEventsEnabled: boolean;
  runEvents: Row[];
  runsEnabled: boolean;
  runs: Row[];
  /** programs rows written by the live route (Cut) */
  programWrites: Row[];
  /** cancelled_at / cancel_reason exist on programs (the planning-foundation migration applied) */
  cancelColumns: boolean;
  /** the log insert fails (not "table missing"): a transient database error */
  runEventsFail: boolean;
  /** the log insert is slow */
  runEventsDelayMs: number;
  /** the versioned cue write fails with this database error (not a version conflict) */
  programUpdateError: { code: string; message?: string } | null;
  /** apply_cue_note (cue-note-fence migration) is not installed */
  cueNoteFnMissing: boolean;
  /** Runs just before apply_cue_note evaluates: models another writer acting between the handler's cue read and the transactional write. */
  beforeCueNote: (() => void) | null;
  /** What apply_cue_note answered, for assertions. */
  cueNoteCalls: Row[];
}

export const PROGRAMS: Row[] = [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, event_id: "event-a", session_id: "session-a", sort_order: n, name: `Cue ${n}`, version: 1, status: "confirmed" }));
// A second show, so scope tests can name a show other than the active one.
PROGRAMS.push(...[1, 2].map((n) => ({ id: `b${n}`, event_id: "event-a", session_id: "session-b", sort_order: n, name: `B cue ${n}`, version: 1, status: "confirmed" })));
export const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export function freshLive(controller: string | null, ageMs = 1000): Row {
  return {
    active_session_id: "session-a", paused_at: null, alert: null,
    progress_by_session: { "session-a": { currentOrder: 1, startedAt: "2026-01-01T00:00:00.000Z" } },
    notes_overrides: {}, item_actuals: {}, version: 10,
    controller_id: controller, controller_claimed_at: controller ? new Date(Date.now() - ageMs).toISOString() : null, event_id: "event-a",
  };
}

export function makeFakeLive() {
  const db: FakeDb = { live: freshLive(null), activity: [], receipts: new Map(), rpcMissing: false, receiptsTableMissing: false, gate: null, runEventsEnabled: false, runEvents: [], runsEnabled: false, runs: [], programWrites: [], cancelColumns: true, runEventsFail: false, runEventsDelayMs: 0, programUpdateError: null, cueNoteFnMissing: false, beforeCueNote: null, cueNoteCalls: [] };
  const reset = (controller: string | null = null) => {
    db.live = freshLive(controller);
    db.activity = [];
    db.receipts = new Map();
    db.rpcMissing = false;
    db.cueNoteFnMissing = false;
    db.beforeCueNote = null;
    db.cueNoteCalls = [];
    db.receiptsTableMissing = false;
    db.gate = null;
    db.runEventsEnabled = false;
    db.runEvents = [];
    db.runsEnabled = false;
    db.runs = [];
    db.programWrites = [];
    db.runEventsFail = false;
    db.runEventsDelayMs = 0;
    db.programUpdateError = null;
    for (const p of PROGRAMS) {
      Object.assign(p, { version: 1, status: "confirmed" });
      delete (p as Row).cancel_reason;
      delete (p as Row).cancelled_at;
    }
  };

  function table(name: string) {
    const filters: [string, unknown][] = [];
    let upd: Row | null = null;
    const q: Record<string, unknown> = {};
    const rows = (): Row[] => {
      if (name === "programs") return PROGRAMS.filter((r) => filters.every(([k, v]) => (r as Row)[k] === v));
      if (name === "runs") return db.runs.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (name === "run_events") return db.runEvents.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (name === "sessions") return [{ id: "session-a", event_id: "event-a", day_label: "D", session_label: "S" }, { id: "session-b", event_id: "event-a", day_label: "D", session_label: "B" }].filter((r) => filters.every(([k, v]) => (r as Row)[k] === v));
      if (name === "activity_log") return db.activity.filter((r) => filters.every(([k, v]) => (r as Row)[k] === v)).reverse();
      if (name === "live_command_receipts") {
        return [...db.receipts.entries()]
          .map(([k, v]) => ({ command_id: k.split("|")[1], event_id: k.split("|")[0], ...v, created_at: new Date().toISOString() }))
          .filter((r) => filters.every(([f, v]) => (r as Row)[f] === v));
      }
      return [];
    };
    const casResult = async () => {
      if (name === "programs") {
        // The versioned cue write used by Cut: match id + event + version, store the patch (version is in it).
        if (db.programUpdateError) return { data: null, error: db.programUpdateError };
        const hit = PROGRAMS.find((r) => filters.every(([k, v]) => (r as Row)[k] === v));
        if (!hit) return { data: [], error: null };
        if (!db.cancelColumns && upd && ("cancelled_at" in upd || "cancel_reason" in upd)) return { data: null, error: { code: "42703", message: "column does not exist" } };
        Object.assign(hit, upd);
        db.programWrites.push({ ...upd });
        return { data: [{ ...hit }], error: null };
      }
      if (name !== "live_state") return { data: [], error: null };
      await tick();
      const ver = filters.find(([k]) => k === "version")?.[1];
      if (db.live.version !== ver) return { data: [], error: null };
      db.live = { ...db.live, ...upd };
      return { data: [{ ...db.live }], error: null };
    };
    q.insert = (rowsIn: Row | Row[]) => {
      const list = Array.isArray(rowsIn) ? rowsIn : [rowsIn];
      if (name === "run_events") {
        return (async () => {
          if (db.runEventsDelayMs) await new Promise((r) => setTimeout(r, db.runEventsDelayMs));
          if (!db.runEventsEnabled) return { data: null, error: { code: "42P01", message: "relation run_events does not exist" } };
          if (db.runEventsFail) return { data: null, error: { code: "57014", message: "statement timeout" } };
          for (const r of list) db.runEvents.push({ ...r, seq: db.runEvents.length + 1, occurred_at: new Date().toISOString(), id: `ev-${db.runEvents.length + 1}` });
          return { data: null, error: null };
        })();
      }
      if (name === "runs") {
        if (!db.runsEnabled) return { select: () => ({ single: async () => ({ data: null, error: { code: "42P01" } }) }) };
        const row = { id: `00000000-0000-4000-8000-0000000000${String(db.runs.length + 1).padStart(2, "0")}`, state: "running", started_at: new Date().toISOString(), ended_at: null, ...list[0] };
        db.runs.push(row);
        return { select: () => ({ single: async () => ({ data: { ...row }, error: null }) }) };
      }
      return Promise.resolve({ data: null, error: null });
    };
    q.select = () => (upd ? casResult() : q);
    q.update = (p: Row) => ((upd = p), q);
    q.eq = (k: string, v: unknown) => (filters.push([k, v]), q);
    q.in = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.then = (res: (v: unknown) => void) => {
      // An awaited update on runs (endLiveRun): apply it to the rows the filters match, as the database would.
      if (name === "runs" && upd) {
        for (const r of rows()) Object.assign(r, upd);
        return res({ data: null, error: null });
      }
      return res({ data: rows(), error: null });
    };
    q.single = async () => {
      if (name !== "live_state") return { data: null, error: null };
      const snapshot = { ...db.live };
      await tick();
      if (db.gate) await db.gate();
      return { data: snapshot, error: null };
    };
    q.maybeSingle = async () => {
      await tick();
      if (name === "runs" && !db.runsEnabled) return { data: null, error: { code: "42P01" } };
      if (name === "live_command_receipts" && db.receiptsTableMissing) return { data: null, error: { code: "42P01" } };
      return { data: rows()[0] ?? null, error: null };
    };
    return q;
  }

  const supabase = {
    from: (n: string) => table(n),
    rpc: async (fn: string, a: Record<string, unknown>) => {
      if (fn === "apply_cue_note") {
        // Models supabase/migrations/20261031090000_cue_note_fence.sql (NOT proof about a database): replay, then cue identity/show/version, then the live CAS + receipt.
        if (db.cueNoteFnMissing) return { data: null, error: { code: "PGRST202", message: "not found" } };
        await tick();
        db.beforeCueNote?.();
        db.cueNoteCalls.push({ ...a });
        const key = a.p_command_id ? `${a.p_event_id}|${a.p_command_id}` : null;
        const prior = key ? db.receipts.get(key) : undefined;
        if (prior) {
          const same = prior.actor === a.p_actor && prior.client_id === a.p_client && prior.action === a.p_action && prior.payload_hash === a.p_payload_hash;
          return { data: same ? { status: "replayed", version: prior.applied_version, state: { ...db.live } } : { status: "mismatch" }, error: null };
        }
        const cue = PROGRAMS.find((p) => p.id === a.p_program_id && p.event_id === a.p_event_id);
        if (!cue) return { data: { status: "cue_missing" }, error: null };
        if (cue.session_id !== a.p_expected_session_id || cue.version !== a.p_expected_program_version) return { data: { status: "cue_changed" }, error: null };
        if (db.live.version !== a.p_expected_version) return { data: { status: "conflict" }, error: null };
        db.live = { ...db.live, notes_overrides: (a.p_patch as Row).notes_overrides, version: (db.live.version as number) + 1 };
        if (key) db.receipts.set(key, { actor: a.p_actor as string, client_id: a.p_client as string | null, action: a.p_action as string, payload_hash: a.p_payload_hash as string, applied_version: db.live.version as number });
        return { data: { status: "applied", version: db.live.version, state: { ...db.live } }, error: null };
      }
      if (fn !== "apply_live_command" || db.rpcMissing) return { data: null, error: { code: "PGRST202", message: "not found" } };
      await tick();
      const key = `${a.p_event_id}|${a.p_command_id}`;
      const r = db.receipts.get(key);
      if (r) {
        const same = r.actor === a.p_actor && r.client_id === a.p_client && r.action === a.p_action && r.payload_hash === a.p_payload_hash;
        return { data: same ? { status: "replayed", version: r.applied_version, state: { ...db.live } } : { status: "mismatch" }, error: null };
      }
      if (db.live.version !== a.p_expected_version) return { data: { status: "conflict" }, error: null };
      db.live = { ...db.live, ...(a.p_patch as Row), version: (db.live.version as number) + 1 };
      db.receipts.set(key, { actor: a.p_actor as string, client_id: a.p_client as string | null, action: a.p_action as string, payload_hash: a.p_payload_hash as string, applied_version: db.live.version as number });
      return { data: { status: "applied", version: db.live.version, state: { ...db.live } }, error: null };
    },
  };
  return { db, supabase, reset };
}
