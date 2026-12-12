// A MODEL of the Device control database functions (supabase/migrations/20261120090000_device_control_lifecycle.sql and 20261123090000_device_control_run_fence.sql) for route tests: epoch serialisation, intent-bound replay, the emergency disarm, pairing create/revoke/redeem on a controllable
// database clock. It mirrors the SQL rules so the routes' mapping can be tested; it is NOT Postgres and proves no locking. The SQL regression and the two-session scripts prove the real functions. `missing` answers "function does not exist" and
// `broken` a generic failure, so the not-installed and unreadable paths are exercised.
import { createHash } from "node:crypto";
type Row = Record<string, unknown>;
const CMDS = ["next", "hold", "resume", "start"];
export function makeControlRpcFake() {
  const st = { mode: "ok" as "ok" | "missing" | "broken", now: Date.parse("2026-11-20T12:00:00Z"), epochs: new Map<string, number>(), armings: [] as Row[], pairings: [] as Row[], disarms: new Map<string, { epoch: number; ids: string[] }>(), receipts: [] as Row[], calls: [] as string[], seq: 0, runUnavailable: false };
  const iso = (ms: number) => new Date(ms).toISOString();
  const id = () => `${String(++st.seq).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const err = () => (st.mode === "missing" ? { code: "PGRST202", message: "Could not find the function public.control_x in the schema cache" } : st.mode === "broken" ? { code: "XX000", message: "boom" } : null);
  const tableErr = () => (st.mode === "missing" ? { code: "42P01", message: 'relation "x" does not exist' } : st.mode === "broken" ? { code: "XX000", message: "boom" } : null);
  const aj = (a: Row) => ({ id: a.id, event_id: a.event_id, show_id: a.show_id, run_id: a.run_id, issue_version: a.issue_version, commands: a.commands, armed_by: a.armed_by, armed_at: iso(a.armed_at as number), expires_at: iso(a.expires_at as number), disarmed_at: a.disarmed_at == null ? null : iso(a.disarmed_at as number), disarm_reason: a.disarm_reason ?? null, epoch: a.epoch, attempt_id: a.attempt_id, intent: a.intent });
  const pj = (p: Row) => ({ id: p.id, event_id: p.event_id, label: p.label, created_at: iso(p.created_at as number), expires_at: iso(p.expires_at as number), used_at: p.used_at == null ? null : iso(p.used_at as number), revoked_at: p.revoked_at == null ? null : iso(p.revoked_at as number), version: p.version, attempt_id: p.attempt_id, intent: p.intent });
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const fns: Record<string, (a: Row) => unknown | Promise<unknown>> = {
    control_snapshot: (a) => { const ev = a.p_event as string; const latest = st.armings.filter((x) => x.event_id === ev).sort((x, y) => (y.epoch as number) - (x.epoch as number))[0]; return { epoch: st.epochs.get(ev) ?? 0, now_ms: st.now, arming: latest ? aj(latest) : null }; },
    control_arm: async (a) => {
      const ev = a.p_event as string; const cmds = [...new Set(a.p_commands as string[])].sort(); const list = a.p_commands as unknown[];
      if (!a.p_attempt) return { status: "invalid" };
      if (typeof a.p_run !== "string" || !a.p_run.trim() || typeof a.p_show !== "string" || !a.p_show.trim() || !Number.isInteger(a.p_issue_version) || (a.p_issue_version as number) < 1) return { status: "invalid_target" };
      if (!Array.isArray(list) || list.length < 1 || list.length > 4 || list.includes(null) || cmds.length !== list.length || !cmds.every((c) => CMDS.includes(c))) return { status: "invalid_commands" };
      if (!Number.isInteger(a.p_minutes) || (a.p_minutes as number) < 1 || (a.p_minutes as number) > 120) return { status: "invalid_minutes" };
      const intent = { kind: "arm", show: a.p_show, run: a.p_run, issueVersion: a.p_issue_version, commands: cmds, minutes: a.p_minutes, expectedEpoch: a.p_expected_epoch };
      const epoch = st.epochs.get(ev) ?? 0;
      const prior = st.armings.find((x) => x.event_id === ev && x.attempt_id === a.p_attempt);
      if (prior) return prior.intent && same(prior.intent, intent) ? { status: "replay", arming: aj(prior), epoch } : { status: "conflict" };
      if (epoch !== a.p_expected_epoch) return { status: "stale", epoch };
      // R1 / M1: the reviewed run is validated at THIS point of the function (after the epoch check, before any write), the way the SQL does under its locks. The model asks the same `currentRunContext` the route uses, so a test can change the current run between
      // the route's own read and this call and the model answers from the run as it stands HERE. `st.runUnavailable` models a schema without the run tables.
      if (st.runUnavailable) return { status: "run_unavailable" };
      const { currentRunContext } = await import("@/lib/server/run-log");
      const ctx = await currentRunContext(client, ev);
      if (!ctx.ok) return { status: "run_unavailable" };
      const cur = { showId: ctx.showId, runId: ctx.runId, issueVersion: ctx.issueVersion };
      if (!ctx.showId || !ctx.runId || ctx.issueVersion === null) return { status: "no_run", current: cur };
      if (ctx.showId !== a.p_show || ctx.runId !== a.p_run || ctx.issueVersion !== a.p_issue_version) return { status: "stale_run", current: cur };
      const replaced: string[] = [];
      for (const x of st.armings) if (x.event_id === ev && x.disarmed_at == null && (x.expires_at as number) > st.now) { x.disarmed_at = st.now; x.disarm_reason = "replaced"; replaced.push(x.id as string); }
      st.epochs.set(ev, epoch + 1);
      const row: Row = { id: id(), event_id: ev, show_id: a.p_show, run_id: a.p_run, issue_version: a.p_issue_version, commands: cmds, armed_by: a.p_actor, armed_at: st.now, expires_at: st.now + (a.p_minutes as number) * 60_000, disarmed_at: null, epoch: epoch + 1, attempt_id: a.p_attempt, intent };
      st.armings.push(row);
      return { status: "ok", arming: aj(row), epoch: epoch + 1, replaced };
    },
    control_disarm: (a) => {
      const ev = a.p_event as string; const key = `${ev}|${a.p_attempt}`;
      if (!a.p_attempt) return { status: "invalid" };
      const prior = st.disarms.get(key); if (prior) return { status: "replay", epoch: prior.epoch, disarmed: prior.ids, attempt_id: a.p_attempt };
      const ids: string[] = [];
      for (const x of st.armings) if (x.event_id === ev && x.disarmed_at == null && (x.expires_at as number) > st.now) { x.disarmed_at = st.now; x.disarm_reason = "disarm"; ids.push(x.id as string); }
      const epoch = (st.epochs.get(ev) ?? 0) + 1; st.epochs.set(ev, epoch); st.disarms.set(key, { epoch, ids });
      return { status: "ok", epoch, disarmed: ids, attempt_id: a.p_attempt };
    },
    control_pair_create: (a) => {
      const ev = a.p_event as string; const lab = String(a.p_label ?? "").trim();
      if (!a.p_attempt || typeof a.p_code_hash !== "string" || a.p_code_hash.length !== 64) return { status: "invalid" };
      if (!lab || [...lab].length > 60 || /[\u0000-\u001f]/.test(lab)) return { status: "invalid_label" };
      if (!Number.isInteger(a.p_minutes) || (a.p_minutes as number) < 1) return { status: "invalid" };
      const intent = { kind: "pair", label: lab, minutes: a.p_minutes };
      const prior = st.pairings.find((x) => x.event_id === ev && x.attempt_id === a.p_attempt);
      if (prior) return prior.intent && same(prior.intent, intent) ? { status: "replay", pairing: pj(prior) } : { status: "conflict" };
      if (st.pairings.filter((x) => x.event_id === ev && x.used_at == null && x.revoked_at == null && (x.expires_at as number) > st.now).length >= 10) return { status: "limit" };
      for (const x of st.pairings) if (x.code_hash === a.p_code_hash && x.used_at == null && x.revoked_at == null && (x.expires_at as number) <= st.now) { x.revoked_at = st.now; (x.version as number)++; }
      if (st.pairings.some((x) => x.code_hash === a.p_code_hash && x.used_at == null && x.revoked_at == null)) return { status: "code_collision" };
      const row: Row = { id: id(), event_id: ev, code_hash: a.p_code_hash, label: lab, created_by: a.p_actor, created_at: st.now, expires_at: st.now + (a.p_minutes as number) * 60_000, used_at: null, revoked_at: null, version: 1, attempt_id: a.p_attempt, intent };
      st.pairings.push(row);
      return { status: "ok", pairing: pj(row) };
    },
    control_pair_revoke: (a) => {
      const p = st.pairings.find((x) => x.id === a.p_id && x.event_id === a.p_event); if (!p) return { status: "not_found" };
      if (p.used_at != null) return { status: "used", pairing: pj(p) };
      if (p.revoked_at != null) return { status: "already_revoked", pairing: pj(p) };
      if ((p.expires_at as number) <= st.now) return { status: "expired", pairing: pj(p) };
      if (p.version !== a.p_version) return { status: "stale", pairing: pj(p) };
      p.revoked_at = st.now; (p.version as number)++;
      return { status: "ok", pairing: pj(p) };
    },
    control_pair_redeem: (a) => {
      if (typeof a.p_hash !== "string" || a.p_hash.length !== 64) return { status: "invalid" };
      const p = st.pairings.find((x) => x.code_hash === a.p_hash && x.used_at == null && x.revoked_at == null && (x.expires_at as number) > st.now); if (!p) return { status: "invalid" };
      p.used_at = st.now; (p.version as number)++;
      return { status: "ok", id: p.id, event_id: p.event_id, label: p.label };
    },
  };
  const chain = (table: string) => {
    const filters: ((r: Row) => boolean)[] = []; let order: { c: string; asc: boolean } | null = null; let lim = 1000;
    const api: Record<string, unknown> = {
      select: () => api, eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return api; }, order: (c: string, o?: { ascending?: boolean }) => { order = { c, asc: o?.ascending !== false }; return api; }, limit: (n: number) => { lim = n; return api; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve((() => {
        const e = tableErr(); if (e) return { data: null, error: e };
        const src = table === "control_receipts" ? st.receipts : table === "control_pairings" ? st.pairings : [];
        const out = src.filter((r) => filters.every((f) => f(r))).map((r) => (table === "control_pairings" ? { ...pj(r), version: r.version } : { ...r, at: iso(r.at as number) }));
        if (order) out.sort((a, b) => ((a as Row)[order!.c] as string) < ((b as Row)[order!.c] as string) ? (order!.asc ? -1 : 1) : (order!.asc ? 1 : -1));
        return { data: out.slice(0, lim), error: null };
      })()).then(res, rej),
    };
    return api;
  };
  const client = {
    rpc: async (fn: string, args: Row) => { st.calls.push(fn); const e = err(); if (e) return { data: null, error: e }; const f = fns[fn]; return f ? { data: JSON.parse(JSON.stringify(await f(args))), error: null } : { data: null, error: { code: "PGRST202", message: "no function" } }; },
    from: (t: string) => chain(t),
  } as never;
  const hashOf = (code: string) => createHash("sha256").update(code).digest("hex");
  return { client, state: st, hashOf, reset() { st.mode = "ok"; st.now = Date.parse("2026-11-20T12:00:00Z"); st.epochs.clear(); st.armings = []; st.pairings = []; st.disarms.clear(); st.receipts = []; st.calls = []; st.seq = 0; st.runUnavailable = false; } };
}
