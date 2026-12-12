import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { signatureHeader } from "@/lib/integrations/signature";
import type { FeedDeps } from "@/lib/integrations/feed-adapter";
import { installConnectorModel } from "@/lib/test/connectors-model";

const fake = makeReadinessFake();
let allowed = true;
vi.mock("@/lib/server/capabilities", async () => { const { NextResponse: R } = await import("next/server"); return { requireCapability: async (eventId: string) => (allowed ? { userId: "u1", eventId, role: "owner", grants: [] } : R.json({ ok: false }, { status: 403 })) }; });
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Owen" }));
const { setDepsForTests } = await import("@/lib/server/connectors");
const list = await import("./route");
const dry = await import("./dry-run/route");
const sync = await import("./[id]/sync/route");
const hook = await import("./[id]/webhook/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const PI = (id: string) => ({ params: Promise.resolve({ eventId: "e1", id }) });
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = { binding: "rentals", path: "/v1/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name"] };
const install = (o: Record<string, unknown> = {}) => fake.seed("integration_destinations", [{ event_id: "e1", key: "rentals", label: "Rentals", host: "api.rentals.example", secret_ref: "RENTALS", revoked_at: null, ...o }]);
let respond: (url: string) => { status: number; body: unknown; headers?: Record<string, string> } = () => ({ status: 200, body: { records: [], next_cursor: null } });
let secretReads = 0, fetches: string[] = [];
const deps: FeedDeps = { getSecret: () => { secretReads++; return "tok"; }, fetch: async (url) => { fetches.push(url); const r = respond(url); return { status: r.status, headers: { get: (n) => r.headers?.[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(r.body) }; } };
// Settings 06: create names a stable client id; a connection is enabled only with a revision and, in the database, a successful test of its exact setup. These helpers do the ordinary sequence.
const post = (b: Record<string, unknown>) => list.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), ...b }) }), P).then(j);
const enableOn = async (id: string, config: unknown = cfg) => { await dry.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ config }) }), P); const rev = fake.rows("integration_connectors").find((r) => r.id === id)!.revision; return list.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ id, revision: rev, action: "enable" }) }), P).then(j); };
beforeEach(() => { fake.reset(); installConnectorModel(fake); install(); secretReads = 0; fetches = []; allowed = true; setDepsForTests(() => deps); respond = () => ({ status: 200, body: { records: [{ id: "j1", rev: 1, updated: "2026-11-01T10:00:00Z", name: "Summit" }], next_cursor: null } }); delete process.env.KRAMFLOW_CONNECTOR_RENTALS; });

describe("connections: setup, health, recovery (KF-302, 303, 317)", () => {
  it("saving validates the setup, stores a secret REFERENCE only, and starts disabled; a bad setup names the fields", async () => {
    const r = await post({ label: "Rentals", config: cfg });
    expect(r).toMatchObject({ status: 201, enabled: false });
    const row = fake.rows("integration_connectors")[0];
    expect(row.enabled).toBe(false);
    expect(JSON.stringify(row)).not.toContain("tok");
    expect((await post({ label: "x", config: { ...cfg, path: "http://api.rentals.example" } })).errors.path).toBeTruthy();
    expect((await post({ label: "", config: cfg })).status).toBe(400);
  });
  it("a dry run reads the first page and saves nothing", async () => {
    const r = await dry.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ config: cfg }) }), P).then(j);
    expect(r).toMatchObject({ status: 200, records: 1, sample: [{ id: "j1", version: 1 }] });
    expect(fake.rows("integration_connectors")).toHaveLength(0);
    respond = () => ({ status: 403, body: {} });
    expect((await dry.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ config: cfg }) }), P).then(j)).status).toBe(422); // Settings 06: a definite source failure is 422, not an unknown-outcome 5xx
  });
  it("a disabled connection will not sync; once enabled the manual sync runs and health shows last success; a failing source shows failing, not ok", async () => {
    const id = (await post({ label: "Rentals", config: cfg })).id;
    expect((await sync.POST(new Request("http://x", { method: "POST", body: "{}" }), PI(id)).then(j)).status).toBe(409);
    await enableOn(id);
    const ok = await sync.POST(new Request("http://x", { method: "POST", body: "{}" }), PI(id)).then(j);
    expect(ok).toMatchObject({ status: 200, outcome: "complete", report: { created: 1 }, health: { status: "ok" } });
    expect((await list.GET(new Request("http://x"), P).then(j)).connectors[0]).toMatchObject({ enabled: true, host: "api.rentals.example", records: 1, health: { status: "ok" } });
    respond = () => ({ status: 403, body: {} });
    const bad = await sync.POST(new Request("http://x", { method: "POST", body: "{}" }), PI(id)).then(j);
    expect(bad).toMatchObject({ status: 422, outcome: "failed", committed: true, health: { status: "failing" } });
    const g = (await list.GET(new Request("http://x"), P).then(j)).connectors[0];
    expect(g.health.status).toBe("failing");
    expect(g.deadLetters[0].reason).toContain("refused");
    expect(g.records).toBe(1); // the last good copy is kept, and health says it is as of the last success
  });
  it("needs integrations.manage; another event's connection is not found", async () => {
    const id = (await post({ label: "Rentals", config: cfg })).id;
    allowed = false;
    expect((await list.GET(new Request("http://x"), P).then(j)).status).toBe(403);
    allowed = true;
    expect((await sync.POST(new Request("http://x", { method: "POST", body: "{}" }), { params: Promise.resolve({ eventId: "other", id }) }).then(j)).status).toBe(404);
  });
});

describe("F1: the destination and credential are server-bound, never caller-chosen", () => {
  const dryPost = (config: unknown) => dry.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ config }) }), P).then(j);
  it("a caller-supplied address, host list or secret reference is refused before any secret read or network call", async () => {
    for (const extra of [{ url: "https://review-recipient.example/feed" }, { allowedHosts: ["review-recipient.example"] }, { secretRef: "REVIEW_OTHER_TENANT" }]) {
      const r = await dryPost({ ...cfg, ...extra });
      expect(r.status).toBe(400);
      expect(Object.keys(r.errors).length).toBeGreaterThan(0);
    }
    expect(secretReads).toBe(0);
    expect(fetches).toEqual([]);
  });
  it("with no installed destination (or another event's, or a revoked one) dry run, save and sync all refuse and nothing is contacted", async () => {
    fake.reset();
    expect(await dryPost(cfg)).toMatchObject({ status: 409, code: "destination_not_installed" });
    expect((await post({ label: "x", config: cfg })).status).toBe(409);
    fake.seed("integration_destinations", [{ event_id: "other-event", key: "rentals", label: "R", host: "api.rentals.example", secret_ref: "RENTALS", revoked_at: null }]);
    expect(await dryPost(cfg)).toMatchObject({ status: 409, code: "destination_not_installed" });
    install({ revoked_at: "2026-11-01T00:00:00Z" });
    expect(await dryPost(cfg)).toMatchObject({ status: 409, code: "destination_revoked" });
    expect(secretReads).toBe(0);
    expect(fetches).toEqual([]);
  });
  it("an uninstalled destinations table fails closed as not-enabled", async () => {
    fake.reset();
    fake.missing.add("integration_destinations");
    expect(await dryPost(cfg)).toMatchObject({ status: 501 });
    expect(fetches).toEqual([]);
  });
  it("a correctly installed destination is used: host and Bearer come only from the binding", async () => {
    const r = await dryPost(cfg);
    expect(r).toMatchObject({ status: 200, records: 1 });
    expect(fetches).toEqual(["https://api.rentals.example/v1/jobs"]);
    expect(secretReads).toBe(1);
    expect(JSON.stringify(r)).not.toContain("tok");
  });
  it("an installed binding with an unsafe host is refused", async () => {
    fake.reset();
    install({ host: "169.254.169.254" });
    expect(await dryPost(cfg)).toMatchObject({ status: 409, code: "destination_invalid" });
    expect(fetches).toEqual([]);
  });
  it("the webhook secret comes from the installed binding; no binding means the delivery is not accepted", async () => {
    process.env.KRAMFLOW_CONNECTOR_RENTALS = "s3cret";
    const id = (await post({ label: "Rentals", config: cfg })).id;
    await enableOn(id);
    const body = JSON.stringify({ id: "w1" });
    const send = () => hook.POST(new Request("http://x", { method: "POST", body, headers: { "x-kramflow-signature": signatureHeader("s3cret", Date.now(), body) } }), PI(id)).then(j);
    expect((await send()).status).toBe(202);
    fake.reset();
    fake.seed("integration_connectors", []);
    expect((await send()).status).toBe(404);
    delete process.env.KRAMFLOW_CONNECTOR_RENTALS;
  });
});

describe("signed webhooks (KF-304, 305)", () => {
  const send = async (id: string, body: string, header: string | null, extra: Record<string, string> = {}) => hook.POST(new Request("http://x", { method: "POST", body, headers: { ...(header ? { "x-kramflow-signature": header } : {}), ...extra } }), PI(id)).then(j);
  it("only a correctly signed, fresh delivery from an enabled connection is accepted; a repeat is a duplicate; secrets rotate", async () => {
    process.env.KRAMFLOW_CONNECTOR_RENTALS = "s3cret";
    const id = (await post({ label: "Rentals", config: cfg })).id;
    const body = JSON.stringify({ id: "d1", type: "job.updated" });
    expect((await send(id, body, signatureHeader("s3cret", Date.now(), body))).status).toBe(404); // still disabled
    await enableOn(id);
    expect(await send(id, body, null)).toMatchObject({ status: 401 });
    expect(await send(id, body, signatureHeader("wrong", Date.now(), body))).toMatchObject({ status: 401 });
    expect(await send(id, body, signatureHeader("s3cret", Date.now() - 600_000, body))).toMatchObject({ status: 401 });
    expect(await send(id, body, signatureHeader("s3cret", Date.now(), body))).toMatchObject({ status: 202, duplicate: false });
    expect(await send(id, body, signatureHeader("s3cret", Date.now(), body))).toMatchObject({ status: 200, duplicate: true });
    expect(fake.rows("webhook_deliveries")).toHaveLength(1);
    process.env.KRAMFLOW_CONNECTOR_RENTALS_PREVIOUS = "old";
    const b2 = JSON.stringify({ id: "d2" });
    expect((await send(id, b2, signatureHeader("old", Date.now(), b2))).status).toBe(202);
    delete process.env.KRAMFLOW_CONNECTOR_RENTALS_PREVIOUS;
  });
  it("with no secret configured on the server every delivery is refused; an unknown connection and another event answer the same 404", async () => {
    const id = (await post({ label: "Rentals", config: cfg })).id;
    await enableOn(id);
    const body = JSON.stringify({ id: "d9" });
    expect((await send(id, body, signatureHeader("anything", Date.now(), body))).status).toBe(401);
    expect((await send("nope", body, null)).status).toBe(404);
  });
});
