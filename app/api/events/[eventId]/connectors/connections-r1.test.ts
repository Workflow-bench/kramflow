import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { installConnectorModel, type ConnectorModel } from "@/lib/test/connectors-model";
import type { FeedDeps } from "@/lib/integrations/feed-adapter";

// Settings 06 R1 routes (M1 refusal codes, M2 scan notes, M4 test freshness, M5 rebuild gate and earlier-copy provenance) over a MODEL of the database functions (lib/test/connectors-model.ts): the routes' contracts, strict acknowledgements, lifecycle, fenced commit and refusals. NOT Postgres: the same rules run on real Postgres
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
let pages: unknown[][] | null = null;
const deps: FeedDeps = { getSecret: () => "tok", fetch: async (url: string) => { sourceCalls++; const cur = new URL(url).searchParams.get("cursor"); const i = cur ? Number(cur.slice(1)) : 0; const ps = pages ?? [page]; return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ records: ps[i], next_cursor: i + 1 < ps.length ? `p${i + 1}` : null }) }; } };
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
  fake.reset(); model = installConnectorModel(fake); allowed = true; sourceCalls = 0; page = [rec("j1")]; pages = null;
  fake.seed("integration_destinations", [{ event_id: "e1", key: "rentals", label: "Rentals", host: "api.rentals.example", secret_ref: "RENTALS", revoked_at: null }]);
  setDepsForTests(() => deps);
});


const cfg2 = { ...cfg, path: "/v2/jobs" };
describe("R1 routes", () => {
  it("a missing connection answers 404 WITH the operation-specific code, so the page does not read it as the event being gone", async () => {
    const miss = crypto.randomUUID();
    expect(await runSync(miss)).toMatchObject({ status: 404, code: "connector_not_found" });
    expect(await patch({ id: miss, revision: 1, action: "disable" })).toMatchObject({ status: 404, code: "connector_not_found" });
    const r = await recs.GET(new Request("http://x"), PI(miss)).then(j);
    expect(r).toMatchObject({ status: 404, code: "connector_not_found" });
  });
  it("the list tells the page, on the server's clock, whether the passed test is still usable", async () => {
    model.clock.ms = Date.now(); // the route reads the real clock for this verdict, so the model's evidence is stamped with it
    const { id } = await live();
    await patch({ id, revision: 2, action: "disable" });
    let v = (await get()).connectors[0];
    expect(v.testedAt).toBeTruthy(); expect(v.testFresh).toBe(true);
    (fake.rows("integration_setup_tests") as any[])[0].tested_at = new Date(Date.now() - 25 * 3600_000).toISOString(); // eslint-disable-line @typescript-eslint/no-explicit-any
    model.clock.ms = Date.now();
    v = (await get()).connectors[0];
    expect(v.testedAt).toBeTruthy(); expect(v.testFresh).toBe(false); // history is kept, eligibility is not
    const again = await patch({ id, revision: 3, action: "enable" });
    expect(again).toMatchObject({ status: 409, code: "needs_test" });
  });
  it("a name-only edit and a pause/enable never make the copy an earlier setup", async () => {
    const { id, rev } = await live();
    expect((await runSync(id, { revision: rev })).status).toBe(200);
    const u = await patch({ id, revision: rev, action: "update", label: "Renamed", config: cfg });
    await patch({ id, revision: u.revision, action: "disable" });
    await dryRun(); await patch({ id, revision: u.revision + 1, action: "enable" });
    const v = (await get()).connectors[0];
    expect(v.label).toBe("Renamed"); expect(v.copyFromEarlierSetup).toBe(false); expect(v.earlierCopy).toBeNull();
    const out = await runSync(id, { revision: u.revision + 2 });
    expect(out).toMatchObject({ status: 200, rebuilt: false });
  });
  it("a changed source is labelled earlier, refused without a confirmed rebuild, and rebuilt from scratch with it; the earlier copy stays viewable", async () => {
    const { id, rev } = await live();
    page = [rec("j1", 5, "OLD SOURCE A")];
    expect((await runSync(id, { revision: rev })).status).toBe(200);
    const u = await patch({ id, revision: rev, action: "update", label: "New source", config: cfg2 });
    await dryRun(cfg2); const e = await patch({ id, revision: u.revision, action: "enable" });
    const v = (await get()).connectors[0];
    expect(v.copyFromEarlierSetup).toBe(true); expect(v.earlierCopy).toMatchObject({ records: 1 });
    page = [rec("j1", 1, "NEW SOURCE B")];
    const calls = sourceCalls;
    const refused = await runSync(id, { revision: e.revision });
    expect(refused).toMatchObject({ status: 409, code: "rebuild_required", committed: false });
    expect(sourceCalls).toBe(calls); // nothing was contacted
    expect(srows()[0].state.snapshots.j1.data.name).toBe("OLD SOURCE A");
    const done = await runSync(id, { revision: e.revision, rebuild: true });
    expect(done).toMatchObject({ status: 200, committed: true, rebuilt: true, scanMode: "full" });
    expect(done.note).toContain("built from scratch");
    expect(srows()[0].state.snapshots.j1).toMatchObject({ version: 1, data: { name: "NEW SOURCE B" } });
    expect(srows()[0].state.retired.snapshots.j1).toMatchObject({ version: 5, data: { name: "OLD SOURCE A" } });
    const after = (await get()).connectors[0];
    expect(after.copyFromEarlierSetup).toBe(false); expect(after.records).toBe(1);
  });
  it("a rebuild larger than one run keeps describing the earlier copy (and serves it from the records route) until the new copy completes", async () => {
    const { id, rev } = await live();
    page = [rec("old1", 5, "OLD SOURCE A")];
    await runSync(id, { revision: rev });
    const u = await patch({ id, revision: rev, action: "update", label: "New", config: cfg2 });
    await dryRun(cfg2); const e = await patch({ id, revision: u.revision, action: "enable" });
    pages = [[rec("n1")], [rec("n2")]];
    // Make the first run stop after one page by failing the second one definitively.
    let fail = true; const inner = deps.fetch;
    setDepsForTests(() => ({ ...deps, fetch: async (url: string, init) => (fail && url.includes("cursor=p1") ? { status: 400, headers: { get: () => null }, text: async () => "{}" } : inner(url, init)) }));
    const r1 = await runSync(id, { revision: e.revision, rebuild: true });
    expect(r1).toMatchObject({ status: 422, committed: true, outcome: "failed" });
    const mid = (await get()).connectors[0];
    expect(mid.rebuilding).toMatchObject({ records: 1 }); expect(mid.records).toBe(1); expect(mid.copyFromEarlierSetup).toBe(true);
    const rr = await recs.GET(new Request("http://x"), PI(id)).then(j);
    expect(rr.items.map((i: { id: string }) => i.id)).toEqual(["old1"]); expect(rr.provenance.copyFromEarlierSetup).toBe(true);
    fail = false;
    const r2 = await runSync(id, { revision: e.revision, rebuild: true });
    expect(r2).toMatchObject({ status: 200, resumed: true, rebuilt: false });
    const done = (await get()).connectors[0];
    expect(done.copyFromEarlierSetup).toBe(false); expect(done.rebuilding).toBeNull(); expect(done.records).toBe(2);
  });
  it("an unfinished full check is continued by an ordinary Copy and the answer says so", async () => {
    const { id, rev } = await live();
    page = [rec("a")];
    await runSync(id, { revision: rev });
    pages = [[rec("a")], [rec("b")]];
    let fail = true; const inner = deps.fetch;
    setDepsForTests(() => ({ ...deps, fetch: async (url: string, init) => (fail && url.includes("cursor=p1") ? { status: 400, headers: { get: () => null }, text: async () => "{}" } : inner(url, init)) }));
    expect((await runSync(id, { revision: rev, fullResync: true })).status).toBe(422);
    expect((await get()).connectors[0].scanPending).toBe("full");
    fail = false;
    const done = await runSync(id, { revision: rev });
    expect(done).toMatchObject({ status: 200, scanMode: "full", requestedMode: "incremental", resumed: true });
    expect(done.note).toContain("unfinished full check was continued");
    expect((await get()).connectors[0].scanPending).toBeNull();
  });
});
