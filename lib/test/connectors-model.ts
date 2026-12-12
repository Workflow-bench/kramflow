// TEST SUPPORT. Never imported by app code. A MODEL of the connection functions in 20261117090000_connections_lifecycle_and_run_fence.sql over the in-memory fake: it mirrors their rules
// (revision compare-and-set, setup-test evidence by setup hash, lease + version fenced commit, archive keeps records) so the routes' contracts can run without a database. It proves the ROUTES, not Postgres:
// the same functions are exercised on real Postgres by supabase/tests/connections_run_fence.sql and the two-session race script.
import type { makeReadinessFake } from "@/lib/test/readiness-fake-db";
type Fake = ReturnType<typeof makeReadinessFake>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Row).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
export interface ConnectorModel { clock: { ms: number }; commits: number; beforeCommit: ((fn: string) => void) | null; failCommit: boolean }
export function installConnectorModel(fake: Fake, startMs = Date.parse("2026-11-17T12:00:00Z")): ConnectorModel {
  const m: ConnectorModel = { clock: { ms: startMs }, commits: 0, beforeCommit: null, failCommit: false };
  const T = (n: string) => fake.rows(n) as Row[];
  const iso = (ms: number) => new Date(ms).toISOString();
  const ok = (data: unknown) => ({ data, error: null });
  const find = (id: string, event?: string) => T("integration_connectors").find((r) => r.id === id && (event === undefined || r.event_id === event));
  const stale = (r: Row) => ({ status: "stale", current: { label: r.label, config: r.config, revision: r.revision, enabled: r.enabled, archived: !!r.archived_at } });
  const H = fake.rpcHandlers;
  H.connector_record_setup_test = (a) => { const h = canon(a.p_config); const rows = T("integration_setup_tests"); const ex = rows.find((r) => r.event_id === a.p_event && r.config_hash === h); const row = { event_id: a.p_event, config_hash: h, tested_by: a.p_user, tested_at: iso(m.clock.ms), records: a.p_records, has_more: a.p_has_more }; if (ex) Object.assign(ex, row); else rows.push(row); return ok(h); };
  H.connector_create = (a) => {
    const ex = find(a.p_id as string);
    if (ex) return ok(ex.event_id !== a.p_event || ex.label !== a.p_label || canon(ex.config) !== canon(a.p_config) ? { status: "conflict" } : { status: "replayed", id: ex.id, revision: ex.revision, enabled: ex.enabled, archived: !!ex.archived_at, label: ex.label, config: ex.config });
    const row = { id: a.p_id, event_id: a.p_event, kind: "feed", label: a.p_label, config: a.p_config, enabled: false, created_by: a.p_user, created_at: iso(m.clock.ms), revision: 1, archived_at: null, updated_at: iso(m.clock.ms) };
    T("integration_connectors").push(row);
    return ok({ status: "created", id: row.id, revision: 1, enabled: false, archived: false, label: row.label, config: row.config });
  };
  H.connector_update = (a) => {
    const r = find(a.p_id as string, a.p_event as string); if (!r) return ok({ status: "not_found" }); if (r.archived_at) return ok({ status: "archived" });
    if (r.revision !== a.p_expected_revision) return ok(stale(r));
    const changed = canon(r.config) !== canon(a.p_config);
    Object.assign(r, { label: a.p_label, config: a.p_config, revision: r.revision + 1, updated_at: iso(m.clock.ms), enabled: changed ? false : r.enabled });
    if (changed) { const s = T("integration_sync_state").find((x) => x.connector_id === r.id); if (s) Object.assign(s, { run_id: null, lease_until: null }); }
    return ok({ status: "updated", id: r.id, revision: r.revision, enabled: r.enabled, paused_by_change: changed, label: r.label, config: r.config });
  };
  H.connector_set_enabled = (a) => {
    const r = find(a.p_id as string, a.p_event as string); if (!r) return ok({ status: "not_found" }); if (r.archived_at) return ok({ status: "archived" });
    if (r.revision !== a.p_expected_revision) return ok(stale(r));
    if (a.p_enabled) { const t = T("integration_setup_tests").find((x) => x.event_id === a.p_event && x.config_hash === canon(r.config)); if (!t || Date.parse(t.tested_at) < m.clock.ms - (a.p_max_test_age_seconds as number) * 1000) return ok({ status: "needs_test" }); }
    Object.assign(r, { enabled: a.p_enabled, revision: r.revision + 1 });
    if (!a.p_enabled) { const s = T("integration_sync_state").find((x) => x.connector_id === r.id); if (s) Object.assign(s, { run_id: null, lease_until: null }); }
    return ok({ status: "updated", id: r.id, revision: r.revision, enabled: r.enabled });
  };
  H.connector_set_archived = (a) => {
    const r = find(a.p_id as string, a.p_event as string); if (!r) return ok({ status: "not_found" });
    if (r.revision !== a.p_expected_revision) return ok(stale(r));
    if (!!r.archived_at === a.p_archived) return ok({ status: "no_change", archived: a.p_archived, revision: r.revision });
    Object.assign(r, { archived_at: a.p_archived ? iso(m.clock.ms) : null, enabled: false, revision: r.revision + 1 });
    if (a.p_archived) { const s = T("integration_sync_state").find((x) => x.connector_id === r.id); if (s) Object.assign(s, { run_id: null, lease_until: null }); }
    return ok({ status: "updated", id: r.id, revision: r.revision, enabled: false, archived: !!r.archived_at });
  };
  H.connector_run_begin = (a) => {
    const r = find(a.p_id as string, a.p_event as string); if (!r) return ok({ status: "not_found" }); if (r.archived_at) return ok({ status: "archived" }); if (!r.enabled) return ok({ status: "off" });
    if (r.revision !== a.p_expected_revision) return ok({ status: "stale", revision: r.revision });
    let s = T("integration_sync_state").find((x) => x.connector_id === r.id); let existed = true;
    if (!s) { existed = false; s = { connector_id: r.id, event_id: a.p_event, state: {}, version: 0, run_id: null, lease_until: null, committed_at: null, config_revision: r.revision }; T("integration_sync_state").push(s); }
    if (s.run_id && s.lease_until && Date.parse(s.lease_until) > m.clock.ms) return ok({ status: "busy", lease_until: s.lease_until });
    Object.assign(s, { run_id: a.p_run, lease_until: iso(m.clock.ms + Math.max(a.p_lease_seconds as number, 5) * 1000) });
    return ok({ status: "started", version: s.version, state: JSON.parse(JSON.stringify(s.state)), state_existed: existed, config_revision: s.config_revision, lease_until: s.lease_until });
  };
  H.connector_run_commit = (a) => {
    m.beforeCommit?.("commit");
    if (m.failCommit) return { data: null, error: { code: "XX000", message: "boom" } };
    const r = find(a.p_id as string); if (!r) return ok({ status: "not_found" }); if (r.archived_at) return ok({ status: "archived" }); if (!r.enabled) return ok({ status: "paused" });
    if (r.revision !== a.p_expected_revision) return ok({ status: "stale_config", revision: r.revision });
    const s = T("integration_sync_state").find((x) => x.connector_id === r.id); if (!s) return ok({ status: "no_state" });
    if (s.run_id !== a.p_run) return ok({ status: "lost" });
    if (!s.lease_until || Date.parse(s.lease_until) <= m.clock.ms) return ok({ status: "expired" });
    if (s.version !== a.p_expected_version) return ok({ status: "stale_version", version: s.version });
    Object.assign(s, { state: JSON.parse(JSON.stringify(a.p_state)), version: s.version + 1, committed_at: iso(m.clock.ms), config_revision: r.revision, run_id: a.p_final ? null : s.run_id, lease_until: a.p_final ? null : iso(m.clock.ms + Math.max(a.p_lease_seconds as number, 5) * 1000) });
    m.commits++;
    return ok({ status: "committed", version: s.version });
  };
  H.connector_run_abort = (a) => { const s = T("integration_sync_state").find((x) => x.connector_id === a.p_id && x.run_id === a.p_run); if (s) Object.assign(s, { run_id: null, lease_until: null }); return ok({ status: "released" }); };
  H.connector_test_status = (a) => ok(T("integration_connectors").filter((c) => c.event_id === a.p_event).flatMap((c) => { const t = T("integration_setup_tests").find((x) => x.event_id === c.event_id && x.config_hash === canon(c.config)); return t ? [{ connector_id: c.id, tested_at: t.tested_at, records: t.records, has_more: t.has_more }] : []; }));
  return m;
}
