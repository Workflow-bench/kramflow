// TEST SUPPORT. Never imported by app code.
//
// A small in-memory stand-in for the tables the readiness routes use, speaking the slice of the Supabase query builder those routes
// call (select / insert / update / upsert, eq / is / in / order / limit, maybeSingle / single / await). It models the prepared
// migration's append-only trigger and unique ids so the route's idempotency and refusal paths run. It is a MODEL, not proof about a
// database: no RLS, no locking, no real constraint checking beyond what is written here.
type Row = Record<string, unknown>;
type Err = { code: string; message: string } | null;

const DEFAULTS: Record<string, () => Row> = {
  requirements: () => ({ quantity: 1, details: {}, source_unknown: false, version: 1, removed_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  requirement_assignments: () => ({ call_version: 1, source_unknown: false, version: 1, removed_at: null, invited_at: null, response: null, responded_at: null, issued_version: null, issued_at: null, acknowledged_version: null, acknowledged_at: null, created_at: new Date().toISOString() }),
  people: () => ({ version: 1, removed_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  media_assets: () => ({ version: 1, approval: "unreviewed", approved_for_version: null, accessible: null, essential: false, removed_at: null, updated_at: new Date().toISOString() }),
  event_essentials: () => ({ version: 1, updated_at: new Date().toISOString() }),
  readiness_assertions: () => ({}),
  person_contacts: () => ({}),
};
const KEY: Record<string, string[]> = { event_essentials: ["event_id", "key"], person_contacts: ["person_id"], program_locks: ["program_id"], user_view_defaults: ["user_id"], notification_prefs: ["user_id", "event_id"], integration_sync_state: ["connector_id"], webhook_deliveries: ["connector_id", "delivery_id"], account_defaults: ["owner_user_id"] };

export function makeReadinessFake() {
  const tables: Record<string, Row[]> = {};
  const missing = new Set<string>();
  const failing = new Set<string>();
  const writes: { table: string; op: string; row: Row }[] = [];
  const t = (n: string) => (tables[n] ??= []);
  const keyOf = (table: string, r: Row) => (KEY[table] ?? ["id"]).map((k) => String(r[k])).join("|");

  function from(table: string) {
    type Filter = (r: Row) => boolean;
    const filters: Filter[] = [];
    let mode: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let payload: Row = {};
    let upsertOn: string | null = null;
    let wantRows = false;
    let orderBy: { col: string; asc: boolean } | null = null;
    let lim: number | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {};
    const err = (): Err => (missing.has(table) ? { code: "42P01", message: `relation "${table}" does not exist` } : failing.has(table) ? { code: "XX000", message: "boom" } : null);

    function exec(): { data: Row[] | null; error: Err } {
      const e = err();
      if (e) return { data: null, error: e };
      const rows = t(table);
      if (mode === "select") {
        let out = rows.filter((r) => filters.every((f) => f(r)));
        if (orderBy) out = [...out].sort((a, b) => (String(a[orderBy!.col] ?? "") < String(b[orderBy!.col] ?? "") ? -1 : 1) * (orderBy!.asc ? 1 : -1));
        if (lim !== null) out = out.slice(0, lim);
        return { data: out.map((r) => ({ ...r })), error: null };
      }
      if (mode === "insert") {
        const row = { ...(DEFAULTS[table]?.() ?? {}), ...payload };
        if (rows.some((r) => keyOf(table, r) === keyOf(table, row))) return { data: null, error: { code: "23505", message: "duplicate key" } };
        rows.push(row);
        writes.push({ table, op: "insert", row: { ...row } });
        return { data: wantRows ? [{ ...row }] : [], error: null };
      }
      if (mode === "upsert") {
        const row = { ...(DEFAULTS[table]?.() ?? {}), ...payload };
        const i = rows.findIndex((r) => keyOf(table, r) === keyOf(table, row));
        if (i >= 0) rows[i] = { ...rows[i], ...payload };
        else rows.push(row);
        writes.push({ table, op: "upsert", row: { ...row } });
        return { data: wantRows ? [{ ...(i >= 0 ? rows[i] : row) }] : [], error: null };
      }
      if (mode === "delete") {
        const gone = rows.filter((r) => filters.every((f) => f(r)));
        for (const r of gone) rows.splice(rows.indexOf(r), 1);
        for (const r of gone) writes.push({ table, op: "delete", row: { ...r } });
        return { data: wantRows ? gone.map((r) => ({ ...r })) : [], error: null };
      }
      // update
      if (table === "readiness_assertions") return { data: null, error: { code: "23001", message: "readiness_assertions is append-only" } };
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      for (const r of hit) Object.assign(r, payload);
      for (const r of hit) writes.push({ table, op: "update", row: { ...r } });
      return { data: wantRows ? hit.map((r) => ({ ...r })) : [], error: null };
    }

    q.select = () => {
      wantRows = true;
      return q;
    };
    q.insert = (row: Row) => ((mode = "insert"), (payload = row), q);
    q.update = (row: Row) => ((mode = "update"), (payload = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined))), q);
    q.delete = () => ((mode = "delete"), q);
    q.not = (c: string, op: string, v: unknown) => (filters.push((r) => (op === "is" ? (r[c] ?? null) !== v : r[c] !== v)), q);
    q.neq = (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q);
    q.gt = (c: string, v: unknown) => (filters.push((r) => String(r[c] ?? "") > String(v)), q);
    q.gte = (c: string, v: unknown) => (filters.push((r) => String(r[c] ?? "") >= String(v)), q);
    q.lt = (c: string, v: unknown) => (filters.push((r) => String(r[c] ?? "") < String(v)), q);
    q.lte = (c: string, v: unknown) => (filters.push((r) => String(r[c] ?? "") <= String(v)), q);
    q.upsert = (row: Row, o?: { onConflict?: string }) => ((mode = "upsert"), (payload = row), (upsertOn = o?.onConflict ?? null), q);
    q.eq = (c: string, v: unknown) => (filters.push((r) => r[c] === v), q);
    q.is = (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q);
    q.in = (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q);
    q.order = (c: string, o?: { ascending?: boolean }) => ((orderBy = { col: c, asc: o?.ascending !== false }), q);
    q.limit = (n: number) => ((lim = n), q);
    q.maybeSingle = async () => {
      const r = exec();
      return { data: r.data && r.data.length ? r.data[0] : null, error: r.error };
    };
    q.single = q.maybeSingle;
    q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(exec()).then(res, rej);
    void upsertOn;
    return q;
  }
  const hooks: { beforeAssert: (() => void) | null; assertFnMissing: boolean; atomicMissing: boolean; beforeAtomic: ((fn: string) => void) | null } = { beforeAssert: null, assertFnMissing: false, atomicMissing: false, beforeAtomic: null };
  // Models apply_readiness_assertion (supabase/migrations/20261101090000_show_readiness.sql): every precondition is checked against the tables at the
  // moment of the insert. A model of the contract, NOT proof of Postgres locking.
  const rpcHandlers: Record<string, (a: Record<string, unknown>) => { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>> = {};
  // MODELS of the prepared atomic functions (R1 F3). Each runs with no await inside, so it cannot interleave with another caller: that is the property the SQL gets from its
  // transaction and shared lock key. A model of the contract, NOT proof of Postgres serialisation (the prepared two-session SQL tests are that).
  const atomic: Record<string, (a: Record<string, unknown>) => { data: unknown; error: unknown }> = {
    ops_claim_exclusive: (a) => {
      const rows = t("ops_records");
      const rec = rows.find((r) => r.id === a.p_id && r.event_id === a.p_event_id && !r.removed_at);
      if (!rec) return { data: { status: "not_found" }, error: null };
      if (rec.version !== a.p_version) return { data: { status: "conflict", row: { ...rec } }, error: null };
      const taken = rows.filter((r) => r.event_id === a.p_event_id && r.kind === a.p_kind && !r.removed_at && r.id !== rec.id && (r.data as Row)?.[a.p_group_field as string] === a.p_group_key && (a.p_counted as string[]).includes(String(r.state))).length;
      if (taken >= (a.p_capacity as number)) return { data: { status: "full" }, error: null };
      rec.state = a.p_to; rec.version = (rec.version as number) + 1; rec.updated_by = a.p_user; rec.updated_at = new Date().toISOString();
      writes.push({ table: "ops_records", op: "update", row: { ...rec } });
      return { data: { status: "ok", row: { ...rec } }, error: null };
    },
    ops_acquire_lock: (a) => {
      const locks = t("program_locks");
      const now = Date.parse(a.p_now as string);
      const live = (l: Row) => Date.parse(l.expires_at as string) > now;
      const cur = locks.find((l) => l.program_id === a.p_program_id && l.event_id === a.p_event_id);
      if (cur && live(cur) && cur.owner_user_id !== a.p_user) return { data: { status: "held", lock: { ...cur } }, error: null };
      if (!cur || !live(cur)) {
        if (locks.filter((l) => l.event_id === a.p_event_id && l.owner_user_id === a.p_user && live(l)).length >= (a.p_max as number)) return { data: { status: "too_many" }, error: null };
      }
      const keepCreated = cur && live(cur) && cur.owner_user_id === a.p_user ? cur.created_at : a.p_now;
      const row = { program_id: a.p_program_id, event_id: a.p_event_id, owner_user_id: a.p_user, owner_name: a.p_user_name, reason: a.p_reason, created_at: keepCreated, expires_at: a.p_expires };
      if (cur) Object.assign(cur, row); else locks.push(row);
      writes.push({ table: "program_locks", op: "upsert", row: { ...row } });
      return { data: { status: "acquired", lock: { ...row } }, error: null };
    },
    ops_release_lock: (a) => {
      const locks = t("program_locks");
      const i = locks.findIndex((l) => l.program_id === a.p_program_id && l.event_id === a.p_event_id);
      if (i < 0) return { data: { status: "changed", lock: null }, error: null };
      const cur = locks[i];
      if (cur.owner_user_id !== a.p_owner || cur.created_at !== a.p_created_at) return { data: { status: "changed", lock: { ...cur } }, error: null };
      locks.splice(i, 1);
      writes.push({ table: "program_locks", op: "delete", row: { ...cur } });
      return { data: { status: "released" }, error: null };
    },
  };
  // Models of ops_move_cues / ops_delete_cues (supabase/migrations/20261107090000_p2_group_cues.sql): all-or-nothing in one step. A MODEL, not Postgres.
  const groupGuard = (a: Record<string, unknown>, ids: string[], needTarget: boolean): { data: unknown } | null => {
    const progs = t("programs").filter((p) => p.event_id === a.p_event_id && ids.includes(String(p.id)));
    if (progs.length !== ids.length) return { data: { status: "refused", reason: "One of those cues is not part of this event." } };
    const stale = progs.find((p) => p.version !== (a.p_versions as Record<string, number>)[String(p.id)]);
    if (stale) return { data: { status: "conflict", id: String(stale.id) } };
    if (progs.some((p) => t("program_locks").some((l) => l.program_id === p.id && l.owner_user_id !== a.p_user && Date.parse(String(l.expires_at)) > Date.now()))) return { data: { status: "refused", reason: "One of those cues is locked by someone else." } };
    const live = t("live_state").find((l) => l.event_id === a.p_event_id);
    const involved = new Set(progs.map((p) => String(p.session_id)).concat(needTarget ? [String(a.p_target_session)] : []));
    if (live?.active_session_id && involved.has(String(live.active_session_id))) return { data: { status: "refused", reason: "A show involved is live." } };
    return null;
  };
  atomic.ops_move_cues = (a) => {
    const ids = Object.keys(a.p_versions as object);
    if (!t("sessions").some((x) => x.id === a.p_target_session && x.event_id === a.p_event_id)) return { data: { status: "refused", reason: "That show is not part of this event." }, error: null };
    const g = groupGuard(a, ids, true);
    if (g) return { ...g, error: null };
    if (a.p_section) {
      const sec = t("partitions").find((x) => x.id === a.p_section && x.event_id === a.p_event_id);
      if (!sec) return { data: { status: "refused", reason: "That section is not part of this event." }, error: null };
      if (t("programs").some((p) => p.partition_id === a.p_section && !ids.includes(String(p.id)))) return { data: { status: "refused", reason: "The section has cues that are not in the group." }, error: null };
      sec.session_id = a.p_target_session;
    }
    let next = Math.max(0, ...t("programs").filter((p) => p.session_id === a.p_target_session).map((p) => Number(p.sort_order ?? 0)));
    const order = t("programs").filter((p) => ids.includes(String(p.id))).sort((x, y) => String(x.session_id).localeCompare(String(y.session_id)) || Number(x.sort_order) - Number(y.sort_order));
    for (const p of order) { next += 1; Object.assign(p, { session_id: a.p_target_session, partition_id: (a.p_section ?? a.p_target_partition ?? null) as string | null, sort_order: next, version: Number(p.version) + 1 }); }
    writes.push({ table: "programs", op: "update", row: { moved: order.length } });
    return { data: { status: "ok", moved: order.map((p) => String(p.id)) }, error: null };
  };
  atomic.ops_delete_cues = (a) => {
    const ids = Object.keys(a.p_versions as object);
    const g = groupGuard(a, ids, false);
    if (g) return { ...g, error: null };
    const doomed = t("programs").filter((p) => ids.includes(String(p.id)));
    for (const p of doomed) t("program_trash").push({ id: `trash-${String(p.id)}`, event_id: a.p_event_id, program_id: p.id, session_id: p.session_id, snapshot: { ...p }, deleted_by: a.p_user, deleted_by_name: a.p_user_name, restored_at: null });
    tables.programs = t("programs").filter((p) => !ids.includes(String(p.id)));
    writes.push({ table: "programs", op: "delete", row: { deleted: doomed.length } });
    return { data: { status: "ok", deleted: doomed.map((p) => String(p.id)) }, error: null };
  };
  async function rpc(fn: string, a: Record<string, unknown>) {
    if (rpcHandlers[fn]) return rpcHandlers[fn](a);
    if (atomic[fn]) {
      if (hooks.atomicMissing) return { data: null, error: { code: "PGRST202", message: "not found" } };
      if (missing.has(fn === "ops_acquire_lock" || fn === "ops_release_lock" ? "program_locks" : fn === "ops_move_cues" || fn === "ops_delete_cues" ? "programs" : "ops_records")) return { data: null, error: { code: "42P01", message: "missing" } };
      hooks.beforeAtomic?.(fn);
      return atomic[fn](a);
    }
    if (fn !== "apply_readiness_assertion" || hooks.assertFnMissing) return { data: null, error: { code: "PGRST202", message: "not found" } };
    hooks.beforeAssert?.();
    const req = t("requirements").find((r) => r.id === a.p_requirement_id && r.event_id === a.p_event_id);
    if (!req || req.removed_at || req.version !== a.p_requirement_version) return { data: { status: "conflict" }, error: null };
    for (const [id, version] of Object.entries(a.p_assignments as Record<string, number>)) {
      const x = t("requirement_assignments").find((r) => r.id === id && r.requirement_id === req.id);
      if (!x || x.removed_at || x.version !== version) return { data: { status: "conflict" }, error: null };
    }
    if (a.p_roster_size !== null && a.p_roster_size !== t("requirement_assignments").filter((r) => r.requirement_id === req.id && !r.removed_at).length) return { data: { status: "conflict" }, error: null };
    if (a.p_media_id) {
      const m = t("media_assets").find((r) => r.id === a.p_media_id);
      if (!m || m.removed_at || m.version !== a.p_media_version) return { data: { status: "conflict" }, error: null };
    }
    const row = { ...(DEFAULTS.readiness_assertions?.() ?? {}), ...(a.p_row as Row) };
    if (t("readiness_assertions").some((r) => r.id === row.id)) return { data: { status: "duplicate" }, error: null };
    t("readiness_assertions").push(row);
    writes.push({ table: "readiness_assertions", op: "insert", row: { ...row } });
    return { data: { status: "applied", row: { ...row } }, error: null };
  }
  return {
    hooks,
    rpcHandlers,
    client: { from, rpc, auth: { admin: { getUserById: async () => ({ data: { user: null } }) } } },
    tables,
    missing,
    failing,
    writes,
    rows: (n: string) => t(n),
    seed: (n: string, rows: Row[]) => void t(n).push(...rows.map((r) => ({ ...(DEFAULTS[n]?.() ?? {}), ...r }))),
    reset: () => {
      for (const k of Object.keys(tables)) delete tables[k];
      missing.clear();
      failing.clear();
      writes.length = 0;
      hooks.beforeAssert = null;
      hooks.assertFnMissing = false;
      hooks.atomicMissing = false;
      hooks.beforeAtomic = null;
      for (const k of Object.keys(rpcHandlers)) delete rpcHandlers[k];
    },
  };
}
