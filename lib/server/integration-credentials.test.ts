import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

// Settings 07. INTENTIONAL contract change versus the earlier file: authentication is now ONE database function on the database clock (integration_credential_authenticate), not a client-side select plus JS checks,
// and last-use is a function that is actually EXECUTED. The old assertions ("update/eq were constructed") could not see that a lazy builder is never run; here the builder only runs when it is awaited.
vi.mock("server-only", () => ({}));

let authResult: { data: unknown; error: unknown } = { data: { status: "denied" }, error: null };
let touchMode: "ok" | "fail" | "hang" = "ok";
const calls: { fn: string; args: Record<string, unknown> }[] = [];
let touchExecuted = 0;
// A LAZY builder: its work happens only when something calls .then (awaits it), exactly like PostgREST's.
const lazy = (fn: string, args: Record<string, unknown>) => ({
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
    calls.push({ fn, args });
    if (fn === "integration_credential_touch") {
      touchExecuted++;
      if (touchMode === "hang") return new Promise(() => {}).then(res, rej);
      if (touchMode === "fail") return Promise.reject(new Error("db down")).then(res, rej);
      return Promise.resolve({ data: null, error: null }).then(res, rej);
    }
    return Promise.resolve(authResult).then(res, rej);
  },
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ rpc: (fn: string, args: Record<string, unknown>) => lazy(fn, args) }) }));

const { createIntegrationToken, hashIntegrationToken, requireIntegrationCredential, bearerToken, CREATABLE_SCOPES } = await import("./integration-credentials");
const { resetRateLimitsForTests } = await import("./api-rate-limit");
const TOKEN = "kf_live_" + "a".repeat(43);
const req = (authorization?: string, url = "http://x/api/v1/events/event-a/state", extra: Record<string, string> = {}) => new Request(url, { headers: { ...(authorization ? { authorization } : {}), ...extra } });
const ok = { data: { status: "ok", id: "cred-1", event_id: "event-a", label: "Companion" }, error: null };

beforeEach(() => { calls.length = 0; touchExecuted = 0; touchMode = "ok"; authResult = ok; resetRateLimitsForTests(); delete process.env.EXTERNAL_API_RATE_LIMIT_PER_MINUTE; delete process.env.EXTERNAL_API_FAILURE_LIMIT_PER_MINUTE; });
afterEach(() => { vi.useRealTimers(); });

describe("tokens", () => {
  it("are URL-safe with the expected prefix and enough entropy; only a sha256 hex digest is ever stored", () => {
    const token = createIntegrationToken();
    expect(token).toMatch(/^kf_live_[A-Za-z0-9_-]{43}$/);
    expect(hashIntegrationToken("kf_live_test")).toBe(createHash("sha256").update("kf_live_test").digest("hex"));
    expect(hashIntegrationToken("kf_live_test")).not.toContain("kf_live_test");
    expect(createIntegrationToken()).not.toBe(createIntegrationToken());
  });
  it("new credentials can only ever carry state:read", () => { expect([...CREATABLE_SCOPES]).toEqual(["state:read"]); });
});

describe("bearerToken: only the Authorization header, bounded and shape-checked", () => {
  it.each([[undefined], ["Basic abc"], ["Bearer"], ["Bearer  "], [`Bearer ${"x".repeat(301)}`], ["Bearer kf_live_short"], ["Bearer not_a_key_prefix_" + "a".repeat(40)], [`Bearer ${TOKEN} extra`], [`Bearer ${TOKEN}\tX`]])("rejects %j", (h) => { expect(bearerToken(req(h))).toBeNull(); });
  it("accepts a well-formed token and ignores a token in the URL or a cookie", () => {
    expect(bearerToken(req(`Bearer ${TOKEN}`))).toBe(TOKEN);
    expect(bearerToken(req(undefined, `http://x/api/v1/events/e/state?token=${TOKEN}&access_token=${TOKEN}`, { cookie: `kf=${TOKEN}`, "x-api-key": TOKEN }))).toBeNull();
  });
});

describe("requireIntegrationCredential", () => {
  it("authenticates by the digest, event and scope on the database, and returns the identity", async () => {
    const result = await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read");
    expect(result).toMatchObject({ id: "cred-1", eventId: "event-a", label: "Companion" });
    expect(calls[0]).toEqual({ fn: "integration_credential_authenticate", args: { p_hash: hashIntegrationToken(TOKEN), p_event: "event-a", p_scope: "state:read" } });
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
  });
  it("EXECUTES the last-use write (a lazy builder that is never awaited would record zero)", async () => {
    await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read");
    expect(touchExecuted).toBe(1);
    expect(calls.at(-1)).toEqual({ fn: "integration_credential_touch", args: { p_id: "cred-1" } });
  });
  it("a use-write failure never denies a valid request", async () => {
    touchMode = "fail";
    expect(await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")).toMatchObject({ id: "cred-1" });
  });
  it("a use-write that never answers is abandoned after a short bound and does not block the read", async () => {
    touchMode = "hang";
    vi.useFakeTimers();
    const p = requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toMatchObject({ id: "cred-1" });
  });
  it.each([[{ status: "denied" }], [null], [{ status: "ok", id: "c", event_id: "event-b" }], [{ status: "ok" }]])("treats %j as unauthorized (revoked, expired, wrong event, wrong scope and unknown are indistinguishable) and records no use", async (data) => {
    authResult = { data, error: null };
    const r = await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read");
    expect(r).toBeInstanceOf(NextResponse);
    expect((r as NextResponse).status).toBe(401);
    expect((r as NextResponse).headers.get("cache-control")).toBe("no-store");
    expect(touchExecuted).toBe(0);
  });
  it("a database failure is 503 (not 'unauthorized' and not success)", async () => {
    authResult = { data: null, error: { message: "boom" } };
    const r = (await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")) as NextResponse;
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("auth_unavailable");
  });
  it("rejects missing/malformed headers before any database call", async () => {
    for (const h of [undefined, "Basic abc", `Bearer ${"x".repeat(301)}`, "Bearer kf_live_short"]) {
      const r = await requireIntegrationCredential(req(h), "event-a", "state:read");
      expect((r as NextResponse).status).toBe(401);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("request limiting (documented configuration, per instance)", () => {
  it("limits each credential per minute with 429 and Retry-After, leaving other credentials alone", async () => {
    process.env.EXTERNAL_API_RATE_LIMIT_PER_MINUTE = "3";
    for (let i = 0; i < 3; i++) expect(await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")).toMatchObject({ id: "cred-1" });
    const limited = (await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")) as NextResponse;
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(limited.headers.get("ratelimit-limit")).toBe("3");
    authResult = { data: { status: "ok", id: "cred-2", event_id: "event-a", label: "Other" }, error: null };
    expect(await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")).toMatchObject({ id: "cred-2" });
  });
  it("sends the window headers on success so a tool can pace itself", async () => {
    const r = (await requireIntegrationCredential(req(`Bearer ${TOKEN}`), "event-a", "state:read")) as { rateHeaders: Record<string, string> };
    expect(r.rateHeaders["RateLimit-Limit"]).toBe("120");
    expect(Number(r.rateHeaders["RateLimit-Remaining"])).toBe(119);
  });
  it("a caller that keeps sending rejected keys is slowed per caller address and event, without touching valid keys of another address", async () => {
    process.env.EXTERNAL_API_FAILURE_LIMIT_PER_MINUTE = "2";
    authResult = { data: { status: "denied" }, error: null };
    for (let i = 0; i < 2; i++) expect(((await requireIntegrationCredential(req(`Bearer ${TOKEN}`, undefined, { "x-forwarded-for": "10.0.0.1" }), "event-a", "state:read")) as NextResponse).status).toBe(401);
    const blocked = (await requireIntegrationCredential(req(`Bearer ${TOKEN}`, undefined, { "x-forwarded-for": "10.0.0.1" }), "event-a", "state:read")) as NextResponse;
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    authResult = ok;
    expect(await requireIntegrationCredential(req(`Bearer ${TOKEN}`, undefined, { "x-forwarded-for": "10.0.0.2" }), "event-a", "state:read")).toMatchObject({ id: "cred-1" });
  });
});
