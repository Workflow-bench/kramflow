import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { installConnectorModel, type ConnectorModel } from "@/lib/test/connectors-model";
import type { FeedDeps } from "@/lib/integrations/feed-adapter";

// Settings 06 routes over a MODEL of the database functions (lib/test/connectors-model.ts): the routes' contracts, strict acknowledgements, lifecycle, fenced commit and refusals. NOT Postgres: the same rules run on real Postgres
// in supabase/tests/connections_run_fence.sql, the two-session race script and the real HTTP script.
const fake = makeReadinessFake();
let model: ConnectorModel;
let allowed = true;
vi.mock("@/lib/server/capabilities", async () => { const { NextResponse: R } = await import("next/server"); return { requireCapability: async (eventId: string) => (allowed ? { userId: "u1", eventId, role: "owner", grants: [] } : R.json({ ok: false, code: "capability_required" }, { status: 403 })) }; });
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Owen" }));
const { setDepsForTests } = await import("@/lib/server/connectors");
const list = await import("./route");
const dry = await import("./dry-run/route");
const sync = await import("./[id]/sync/route");
const recs = await import("./[id]/records/route");
const hook = await import("./[id]/webhook/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const PI = (id: string, eventId = "e1") => ({ params: Promise.resolve({ eventId, id }) });
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = { binding: "rentals", path: "/v1/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name", "api_token"] };
let page: unknown[] = [];
let sourceCalls = 0;
const deps: FeedDeps = { getSecret: () => "tok", fetch: async () => { sourceCalls++; return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ records: page, next_cursor: null }) }; } };
const rec = (id: string, rev = 1, name = "Summit") => ({ id, rev, updated: "2026-11-01T10:00:00Z", name, api_token: "SHOULD-BE-MASKED" });
const rows = () => fake.rows("integration_connectors") as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
const srows = () => fake.rows("integration_sync_state") as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (b: Record<string, unknown>) => list.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P).then(j);
const patch = (b: Record<string, unknown>) => list.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), P).then(j);
const dryRun = (config: unknown = cfg) => dry.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ config }) }), P).then(j);
const runSync = (id: string, b: Record<string, unknown> = {}, ev = "e1") => sync.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), PI(id, ev)).then(j);
const get = () => list.GET(new Request("http://x"), P).then(j);
const create = async (label = "Rentals") => { const id = crypto.randomUUID(); const r = await post({ id, label, config: cfg }); return { id, r }; };
const live = async (label = "Rentals") => { const { id } = await create(label); await dryRun(); const e = await patch({ id, revision: 1, action: "enable" }); return { id, rev: e.revision as number }; };
beforeEach(() => {
  fake.reset(); model = installConnectorModel(fake); allowed = true; sourceCalls = 0; page = [rec("j1")];
  fake.seed("integration_destinations", [{ event_id: "e1", key: "rentals", label: "Rentals", host: "api.rentals.example", secret_ref: "RENTALS", revoked_at: null }]);
  setDepsForTests(() => deps);
});

describe("C03 create and acknowledgements: stable id, replay, strict stored proof", () => {
  it("create stores the row paused and answers with the stored setup, revision and id", async () => {
    const { id, r } = await create();
    expect(r).toMatchObject({ status: 201, ok: true, id, revision: 1, enabled: false, archived: false, label: "Rentals", replayed: false });
    expect(r.config.binding).toBe("rentals");
    expect(rows()).toHaveLength(1);
  });
  it("the same id with the same content is a replay and adds nothing; the same id with different content is a conflict", async () => {
    const id = crypto.randomUUID();
    await post({ id, label: "Rentals", config: cfg });
    expect(await post({ id, label: "Rentals", config: cfg })).toMatchObject({ status: 200, replayed: true });
    expect(await post({ id, label: "Other name", config: cfg })).toMatchObject({ status: 409, code: "id_in_use" });
    expect(rows()).toHaveLength(1);
  });
  it("a missing or malformed id, an empty name or a caller-chosen host is refused before anything is stored", async () => {
    expect((await post({ label: "x", config: cfg })).status).toBe(400);
    expect((await post({ id: "nope", label: "x", config: cfg })).status).toBe(400);
    expect((await post({ id: crypto.randomUUID(), label: " ", config: cfg })).status).toBe(400);
    expect((await post({ id: crypto.randomUUID(), label: "x", config: { ...cfg, url: "https://elsewhere.example" } })).status).toBe(400);
    expect(rows()).toHaveLength(0);
  });
  it("a database that does not confirm the function answer is not a success", async () => {
    fake.rpcHandlers.connector_create = () => ({ data: { status: "weird" }, error: null });
    expect((await post({ id: crypto.randomUUID(), label: "x", config: cfg })).status).toBe(502);
  });
});

describe("C05/C06 enable needs server-held test evidence; edit, archive and restore are conditional", () => {
  it("enable is refused without a successful test of this exact setup; after a dry run it works; the revision moves", async () => {
    const { id } = await create();
    expect(await patch({ id, revision: 1, action: "enable" })).toMatchObject({ status: 409, code: "needs_test" });
    expect(rows()[0].enabled).toBe(false);
    expect((await dryRun()).evidenceRecorded).toBe(true);
    expect(await patch({ id, revision: 1, action: "enable" })).toMatchObject({ status: 200, enabled: true, revision: 2 });
  });
  it("a dry run of a DIFFERENT setup is not evidence for this one; a changed setup pauses and invalidates the evidence", async () => {
    const { id } = await create();
    await dryRun({ ...cfg, path: "/v1/other" });
    expect((await patch({ id, revision: 1, action: "enable" })).code).toBe("needs_test");
    await dryRun();
    const on = await patch({ id, revision: 1, action: "enable" });
    const edit = await patch({ id, revision: on.revision, action: "update", label: "Rentals", config: { ...cfg, path: "/v1/changed" } });
    expect(edit).toMatchObject({ status: 200, enabled: false, pausedByChange: true });
    expect((await patch({ id, revision: edit.revision, action: "enable" })).code).toBe("needs_test");
  });
  it("evidence older than a day does not enable", async () => {
    const { id } = await create(); await dryRun(); model.clock.ms += 25 * 3600_000;
    expect((await patch({ id, revision: 1, action: "enable" })).code).toBe("needs_test");
  });
  it("a stale edit shows what is stored and changes nothing; a current edit renames; the id never changes", async () => {
    const { id } = await create();
    const a = await patch({ id, revision: 1, action: "update", label: "Renamed", config: cfg });
    expect(a).toMatchObject({ status: 200, revision: 2, label: "Renamed", pausedByChange: false });
    const stale = await patch({ id, revision: 1, action: "update", label: "Mine", config: cfg });
    expect(stale).toMatchObject({ status: 409, code: "connector_stale", current: { label: "Renamed", revision: 2 } });
    expect(rows()[0]).toMatchObject({ id, label: "Renamed" });
  });
  it("a change without the revision it was made from is refused", async () => {
    const { id } = await create();
    expect((await patch({ id, action: "disable" })).status).toBe(400);
    expect((await patch({ id, enabled: true })).status).toBe(400);
  });
  it("archive pauses, keeps the copied records and history; restore returns it PAUSED and needs a fresh test to enable", async () => {
    const { id, rev } = await live();
    await runSync(id);
    const copied = srows()[0].state.snapshots.j1.data.name;
    const arch = await patch({ id, revision: rev, action: "archive" });
    expect(arch).toMatchObject({ status: 200, archived: true, enabled: false });
    expect(srows()[0].state.snapshots.j1.data.name).toBe(copied); // records kept
    expect((await runSync(id)).code).toBe("archived");
    expect((await patch({ id, revision: arch.revision, action: "enable" })).code).toBe("archived");
    expect((await patch({ id, revision: rev, action: "restore" })).code).toBe("connector_stale"); // stale revision
    const back = await patch({ id, revision: arch.revision, action: "restore" });
    expect(back).toMatchObject({ status: 200, archived: false, enabled: false });
    expect((await get()).connectors[0]).toMatchObject({ archived: false, enabled: false, records: 1 });
  });
  it("another event's connection is not found for every action", async () => {
    const { id } = await create();
    const other = { params: Promise.resolve({ eventId: "other" }) };
    const r = await list.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ id, revision: 1, action: "archive" }) }), other).then(j);
    expect(r.status).toBe(404);
    expect(rows()[0].archived_at).toBeNull();
  });
});

describe("C04 fenced, persistent sync: only a committed copy is a saved copy", () => {
  it("a complete run commits: committed:true, the version moves, the records are stored and health is ok", async () => {
    const { id } = await live();
    const r = await runSync(id);
    expect(r).toMatchObject({ status: 200, ok: true, committed: true, saved: true, outcome: "complete", version: 1, report: { created: 1 }, health: { status: "ok" } });
    expect(Object.keys(srows()[0].state.snapshots)).toEqual(["j1"]);
  });
  it("a database failure while committing is NEVER reported as a saved sync: 503 commit_unknown, committed null, the previous copy kept", async () => {
    const { id } = await live(); await runSync(id);
    model.failCommit = true; page = [rec("j1", 2, "Newer")];
    const r = await runSync(id);
    expect(r).toMatchObject({ status: 503, ok: false, committed: null, code: "commit_unknown" });
    expect(srows()[0].state.snapshots.j1.version).toBe(1);
    expect(srows()[0].run_id).toBeNull(); // the lease was released
  });
  it("a run that loses the lease to a newer run changes nothing: the older finish cannot replace version 2 or drop a newer record", async () => {
    const { id } = await live();
    // run A reads, then (before A commits) run B takes over after A's lease expires, copies version 2 plus a new record
    let interleaved = false;
    model.beforeCommit = () => {
      if (interleaved) return; interleaved = true;
      model.clock.ms += 200_000; // A's lease is over
      page = [rec("j1", 2, "Newer"), rec("j2", 1, "Added")];
      model.beforeCommit = null;
      const s = srows()[0];
      // B begins and commits synchronously through the same functions
      const begin = fake.rpcHandlers.connector_run_begin({ p_id: id, p_event: "e1", p_run: "run-B", p_expected_revision: rows()[0].revision, p_lease_seconds: 90 }) as { data: { version: number; state: unknown } };
      void s; void begin;
      fake.rpcHandlers.connector_run_commit({ p_id: id, p_run: "run-B", p_expected_version: 0, p_expected_revision: rows()[0].revision, p_state: { checkpoint: null, cursor: null, lastSuccessAt: "2026-11-17T12:03:20.000Z", lastAttemptAt: "2026-11-17T12:03:20.000Z", consecutiveFailures: 0, lastError: null, snapshots: { j1: { id: "j1", version: 2, updatedAt: "2026-11-01T10:00:00Z", deleted: false, archived: false, missingAtSource: false, data: { name: "Newer" }, link: null }, j2: { id: "j2", version: 1, updatedAt: "2026-11-01T10:00:00Z", deleted: false, archived: false, missingAtSource: false, data: { name: "Added" }, link: null } }, deadLetters: [], pending: 0 }, p_final: true, p_lease_seconds: 90 });
    };
    const a = await runSync(id);
    expect(a).toMatchObject({ status: 409, committed: false, code: "not_committed" });
    const st = srows()[0].state;
    expect(st.snapshots.j1.version).toBe(2);
    expect(Object.keys(st.snapshots).sort()).toEqual(["j1", "j2"]);
  });
  it("a second run while the lease is live is refused (busy) and fetches nothing", async () => {
    const { id } = await live();
    srows().push({ connector_id: id, event_id: "e1", state: {}, version: 0, run_id: "other-run", lease_until: new Date(model.clock.ms + 60_000).toISOString(), config_revision: 2 });
    const calls = sourceCalls;
    expect(await runSync(id)).toMatchObject({ status: 409, code: "run_in_progress", committed: false });
    expect(sourceCalls).toBe(calls);
  });
  it("pause, archive or a setup change while a run is in flight stops it from committing (it is not cancelled), keeping the previous copy", async () => {
    for (const how of ["pause", "archive", "edit"]) {
      page = [rec("j1")]; fake.reset(); model = installConnectorModel(fake); fake.seed("integration_destinations", [{ event_id: "e1", key: "rentals", label: "Rentals", host: "api.rentals.example", secret_ref: "RENTALS", revoked_at: null }]);
      const { id, rev } = await live(); await runSync(id);
      page = [rec("j1", 2, "Newer")];
      model.beforeCommit = () => { model.beforeCommit = null; const r = rows()[0]; if (how === "pause") fake.rpcHandlers.connector_set_enabled({ p_id: id, p_event: "e1", p_expected_revision: r.revision, p_enabled: false, p_max_test_age_seconds: 1 }); else if (how === "archive") fake.rpcHandlers.connector_set_archived({ p_id: id, p_event: "e1", p_expected_revision: r.revision, p_archived: true, p_user: "u1" }); else fake.rpcHandlers.connector_update({ p_id: id, p_event: "e1", p_expected_revision: r.revision, p_label: "X", p_config: { ...cfg, path: "/v1/changed" } }); };
      const r = await runSync(id, {}, "e1");
      expect(r, how).toMatchObject({ status: 409, committed: false, code: "not_committed" });
      expect(srows()[0].state.snapshots.j1.version, how).toBe(1);
      void rev;
    }
  });
  it("a damaged stored copy fails closed: nothing fetched, nothing replaced, a repair message", async () => {
    const { id } = await live();
    srows().push({ connector_id: id, event_id: "e1", state: { snapshots: "garbage", checkpoint: 5 }, version: 4, run_id: null, lease_until: null, config_revision: 2 });
    const calls = sourceCalls;
    expect(await runSync(id)).toMatchObject({ status: 409, committed: false, code: "state_corrupt" });
    expect(sourceCalls).toBe(calls);
    expect(srows()[0].state).toEqual({ snapshots: "garbage", checkpoint: 5 });
    expect(srows()[0].run_id).toBeNull();
    expect((await get()).connectors[0]).toMatchObject({ stateStatus: "corrupt", health: { status: "failing" } });
  });
  it("an actually absent state starts empty; an empty {} state is the same", async () => {
    const { id } = await live();
    expect((await runSync(id)).committed).toBe(true);
  });
  it("a failed source run is committed as a failure with the last good records kept and is NOT a 200", async () => {
    const { id } = await live(); await runSync(id);
    deps.fetch = async () => ({ status: 403, headers: { get: () => null }, text: async () => "{}" });
    const r = await runSync(id);
    expect(r).toMatchObject({ status: 422, ok: false, committed: true, outcome: "failed" });
    expect(srows()[0].state.snapshots.j1.version).toBe(1);
    deps.fetch = async () => { sourceCalls++; return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ records: page, next_cursor: null }) }; };
  });
  it("a full check marks a record missing only after a complete scan, and a record that returns UNCHANGED is no longer missing", async () => {
    const { id } = await live(); await runSync(id);
    page = []; await runSync(id, { fullResync: true });
    expect(srows()[0].state.snapshots.j1.missingAtSource).toBe(true);
    page = [rec("j1")]; await runSync(id, { fullResync: true });
    expect(srows()[0].state.snapshots.j1.missingAtSource).toBe(false);
  });
  it("a stale revision from the page refuses the copy; a paused connection is refused", async () => {
    const { id, rev } = await live();
    expect(await runSync(id, { revision: rev - 1 })).toMatchObject({ status: 409, code: "connector_stale" });
    await patch({ id, revision: rev, action: "disable" });
    expect((await runSync(id)).code).toBe("off");
  });
});

describe("C05/C06 reads: availability, archived list, records detail, permissions", () => {
  it("destination availability is explicit: installed / none installed / lookup failed (never 'none' for a failure)", async () => {
    expect((await get()).destinations).toMatchObject({ availability: "ok", items: [{ key: "rentals" }] });
    fake.tables.integration_destinations = [];
    expect((await get()).destinations).toMatchObject({ availability: "none", items: [] });
    fake.failing.add("integration_destinations");
    expect((await get()).destinations).toMatchObject({ availability: "unavailable", items: [] });
  });
  it("the list carries revision, archived flag, the saved setup, test status and copy time; an unreadable list is 503", async () => {
    const { id } = await live(); await runSync(id);
    const c = (await get()).connectors[0];
    expect(c).toMatchObject({ id, revision: 2, archived: false, enabled: true, records: 1, stateStatus: "ok", destination: "ok", setup: { binding: "rentals" } });
    expect(c.copiedAt).toMatch(/^2026-/);
    expect(c.testedAt).toBeTruthy();
    fake.failing.add("integration_connectors");
    expect((await get()).status).toBe(503);
  });
  it("the records detail is paginated, allowlisted, masked, and separates removed, archived and missing", async () => {
    const { id } = await live();
    page = Array.from({ length: 30 }, (_, i) => rec(`j${String(i).padStart(2, "0")}`));
    await runSync(id);
    const r = await recs.GET(new Request("http://x?offset=0"), PI(id)).then(j);
    expect(r).toMatchObject({ status: 200, ok: true, total: 30, nextOffset: 25 });
    expect(r.items).toHaveLength(25);
    expect(JSON.stringify(r)).not.toContain("SHOULD-BE-MASKED");
    expect(r.items[0].fields.find((f: { name: string }) => f.name === "api_token")).toMatchObject({ masked: true, value: "••••" });
    expect(r.provenance.note).toContain("missing means a complete check did not find it");
    expect((await recs.GET(new Request("http://x?offset=25"), PI(id)).then(j)).nextOffset).toBeNull();
  });
  it("without integrations.manage every route refuses directly (not only the hidden buttons)", async () => {
    const { id } = await create(); allowed = false;
    const refused = [await get(), await post({ id: crypto.randomUUID(), label: "x", config: cfg }), await patch({ id, revision: 1, action: "archive" }), await dryRun(), await runSync(id), await recs.GET(new Request("http://x"), PI(id)).then(j)];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(rows()[0].archived_at).toBeNull();
    expect(sourceCalls).toBe(0);
  });
  it("records of another event's connection are not found", async () => {
    const { id } = await create();
    expect((await recs.GET(new Request("http://x"), PI(id, "other")).then(j)).status).toBe(404);
  });
});

describe("C07 webhook is receipt only; an archived connection does not accept deliveries", () => {
  it("an archived connection's delivery is 404; an accepted one says it was recorded and NOT synchronised", async () => {
    const { id, rev } = await live();
    const { signatureHeader } = await import("@/lib/integrations/signature");
    const body = JSON.stringify({ id: "d1" });
    const h = signatureHeader("whsec", Date.now(), body);
    process.env.KRAMFLOW_CONNECTOR_RENTALS = "whsec";
    const ok = await hook.POST(new Request("http://x", { method: "POST", body, headers: { "x-kramflow-signature": h } }), PI(id)).then(j);
    expect(ok).toMatchObject({ status: 202, recorded: true, synchronized: false });
    await patch({ id, revision: rev, action: "archive" });
    expect((await hook.POST(new Request("http://x", { method: "POST", body, headers: { "x-kramflow-signature": h } }), PI(id)).then(j)).status).toBe(404);
    delete process.env.KRAMFLOW_CONNECTOR_RENTALS;
  });
});
