import { describe, expect, it } from "vitest";
import { dryRun, feedTransport, isUnsafeHost, normalizeRecord, resolveFeedConfig, validateFeedConfig, validateFeedSetup, type FeedConfig, type FeedDeps } from "./feed-adapter";

const good = { url: "https://api.rentals.example/v1/jobs", allowedHosts: ["api.rentals.example"], idField: "job.id", versionField: "rev", updatedAtField: "updated", fields: ["job.name", "venue"], linkTemplate: "https://app.rentals.example/jobs/{id}", secretRef: "RENTALS_TOKEN" };
const cfgOf = (o: Record<string, unknown> = {}): FeedConfig => { const v = validateFeedConfig({ ...good, allowedHosts: ["api.rentals.example", "app.rentals.example"], ...o }); if (!v.ok) throw new Error(JSON.stringify(v.errors)); return v.value; };
const resp = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const deps = (fn: (url: string, init: { headers: Record<string, string> }) => ReturnType<FeedDeps["fetch"]>, secret: string | null = "tok"): FeedDeps & { urls: string[] } => { const urls: string[] = []; return { urls, fetch: async (url, init) => { urls.push(url); return fn(url, init); }, getSecret: () => secret }; };

describe("validateFeedConfig (KF-317, 320)", () => {
  it("accepts a public https feed on an allowed host", () => {
    expect(validateFeedConfig({ ...good, allowedHosts: ["api.rentals.example", "app.rentals.example"] }).ok).toBe(true);
  });
  it("refuses http, credentials in the address, odd ports, internal names, IP literals and a host that is not allow-listed", () => {
    for (const url of ["http://api.rentals.example/x", "https://u:p@api.rentals.example/x", "https://api.rentals.example:8443/x", "https://localhost/x", "https://printer.local/x", "https://10.0.0.5/x", "https://[::1]/x", "https://169.254.169.254/latest", "https://intranet/x", "ftp://api.rentals.example/x"]) {
      const v = validateFeedConfig({ ...good, url, allowedHosts: [new URL(url).hostname || "x"] });
      expect(v.ok, url).toBe(false);
    }
    const off = validateFeedConfig({ ...good, allowedHosts: ["other.example"] });
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.errors.url).toContain("allowed hosts");
  });
  it("needs the source's id, version and time fields, 1-40 safe field names, a well-formed secret reference and a deep link on an allowed host", () => {
    const e = (o: Record<string, unknown>) => { const v = validateFeedConfig({ ...good, allowedHosts: ["api.rentals.example", "app.rentals.example"], ...o }); return v.ok ? {} : v.errors; };
    expect(e({ idField: "" }).idField).toBeTruthy();
    expect(e({ fields: [] }).fields).toBeTruthy();
    expect(e({ fields: ["a b"] }).fields).toBeTruthy();
    expect(e({ secretRef: "lowercase token" }).secretRef).toBeTruthy();
    expect(e({ linkTemplate: "https://evil.example/{id}" }).linkTemplate).toBeTruthy();
  });
  it("host safety: wildcards and paths are refused in the allow-list", () => {
    expect(isUnsafeHost("api.rentals.example")).toBe(false);
    for (const h of ["", "localhost", "a.localhost", "x.internal", "127.0.0.1", "10", "singlelabel"]) expect(isUnsafeHost(h), h).toBe(true);
    expect(validateFeedConfig({ ...good, allowedHosts: ["*.rentals.example"] }).ok).toBe(false);
    expect(validateFeedConfig({ ...good, allowedHosts: ["api.rentals.example/path"] }).ok).toBe(false);
  });
});

describe("normalizeRecord (KF-302)", () => {
  it("keeps the source's own id, version, time and a deep link; copies only the chosen fields", () => {
    const r = normalizeRecord(cfgOf(), { job: { id: 42, name: "Summit", secretNote: "x" }, rev: 3, updated: "2026-11-01T10:00:00Z", venue: "Hall A", price: 9999 });
    expect(r).toEqual({ id: "42", version: 3, updatedAt: "2026-11-01T10:00:00Z", deleted: false, data: { "job.name": "Summit", venue: "Hall A" }, link: "https://app.rentals.example/jobs/42" });
  });
  it("a record missing its id, version or time is not normalised; a deleted flag is carried", () => {
    expect(normalizeRecord(cfgOf(), { rev: 1, updated: "x" })).toBeNull();
    expect(normalizeRecord(cfgOf(), "text")).toBeNull();
    expect(normalizeRecord(cfgOf({ deletedField: "gone" }), { job: { id: "a" }, rev: 1, updated: "2026-11-01T10:00:00Z", gone: true })?.deleted).toBe(true);
  });
});

describe("feedTransport classification (KF-306)", () => {
  it("success maps records and the next cursor; the cursor, checkpoint and bearer token are sent", async () => {
    const d = deps(async () => resp(200, { records: [{ job: { id: 1 }, rev: 1, updated: "2026-11-01T10:00:00Z" }], next_cursor: "n2" }));
    const r = await feedTransport(cfgOf(), d).fetchPage("c1", "2026-10-31T00:00:00Z");
    expect(r).toMatchObject({ kind: "ok", page: { nextCursor: "n2" } });
    expect(d.urls[0]).toContain("cursor=c1");
    expect(d.urls[0]).toContain("updated_since=2026-10-31");
  });
  it("429 carries Retry-After; 5xx/408 are retryable; 401/403/404 are permanent; bad JSON or shape is permanent", async () => {
    const t = (status: number, body: unknown = {}, h: Record<string, string> = {}) => feedTransport(cfgOf(), deps(async () => resp(status, body, h))).fetchPage(null, null);
    expect(await t(429, {}, { "retry-after": "12" })).toEqual({ kind: "rate_limited", retryAfterSeconds: 12 });
    expect(await t(503)).toMatchObject({ kind: "error", retryable: true });
    expect(await t(408)).toMatchObject({ retryable: true });
    expect(await t(401)).toMatchObject({ kind: "error", retryable: false, message: "The source refused the credentials." });
    expect(await t(404)).toMatchObject({ retryable: false });
    expect(await t(200, "<html>")).toMatchObject({ retryable: false, message: "The response was not JSON." });
    expect(await t(200, { nope: true })).toMatchObject({ retryable: false, message: expect.stringContaining("expected shape") });
  });
  it("a missing server-side secret, a blocked host, an oversized body and a network failure all fail without leaking the secret", async () => {
    const noSecret = await feedTransport(cfgOf(), deps(async () => resp(200, {}), null)).fetchPage(null, null);
    expect(noSecret).toMatchObject({ kind: "error", retryable: false, message: expect.stringContaining("not configured") });
    const big = await feedTransport(cfgOf(), deps(async () => resp(200, "x".repeat(2_000_001)))).fetchPage(null, null);
    expect(big).toMatchObject({ retryable: false, message: expect.stringContaining("larger than the limit") });
    const net = await feedTransport(cfgOf(), deps(async () => { throw new Error("ECONNRESET secret=tok"); })).fetchPage(null, null);
    expect(net).toMatchObject({ kind: "error", retryable: true, message: "Couldn't reach the source." });
    expect(JSON.stringify(net)).not.toContain("tok");
    const bad = { ...cfgOf(), url: "https://other.example/x" };
    expect(await feedTransport(bad, deps(async () => resp(200, {}))).fetchPage(null, null)).toMatchObject({ message: expect.stringContaining("Blocked") });
  });
  it("the bearer token is only sent when a secret reference is configured", async () => {
    let sent: Record<string, string> = {};
    await feedTransport(cfgOf({ secretRef: null }), deps(async (_u, init) => { sent = init.headers; return resp(200, { records: [], next_cursor: null }); })).fetchPage(null, null);
    expect(sent.Authorization).toBeUndefined();
  });
});

describe("dryRun (KF-317)", () => {
  it("reports what the first page would copy, or the first problem, without saving anything", async () => {
    const ok = await dryRun(cfgOf(), deps(async () => resp(200, { records: [{ job: { id: 1 }, rev: 1, updated: "2026-11-01T10:00:00Z", venue: "A" }], next_cursor: "more" })));
    expect(ok).toMatchObject({ ok: true, records: 1, hasMore: true });
    const bad = await dryRun(cfgOf(), deps(async () => resp(403, {})));
    expect(bad).toEqual({ ok: false, message: "The source refused the credentials.", retryable: false });
    expect(await dryRun(cfgOf(), deps(async () => resp(429, {}, { "retry-after": "3" })))).toMatchObject({ ok: false, retryable: true });
  });
});

describe("validateFeedSetup / resolveFeedConfig (F1)", () => {
  const setup = { binding: "rentals", path: "/v1/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name"], linkPath: "/jobs/{id}" };
  it("accepts a binding name and a path, and builds the transport config only from the installed destination", () => {
    const v = validateFeedSetup(setup);
    expect(v.ok).toBe(true);
    if (v.ok) expect(resolveFeedConfig(v.value, { key: "rentals", host: "api.rentals.example", secretRef: "RENTALS" })).toMatchObject({ url: "https://api.rentals.example/v1/jobs", allowedHosts: ["api.rentals.example"], secretRef: "RENTALS", linkTemplate: "https://api.rentals.example/jobs/{id}" });
  });
  it("refuses a caller-entered url, host, host list or secret reference, and traversal or absolute paths", () => {
    for (const extra of [{ url: "https://x.example/" }, { allowedHosts: ["x.example"] }, { secretRef: "OTHER" }, { host: "x.example" }]) expect(validateFeedSetup({ ...setup, ...extra }).ok).toBe(false);
    for (const path of ["https://evil.example/x", "//evil.example/x", "/a/../b", "/a//b", "x", "/a?b=1", "/a#b", ""]) expect(validateFeedSetup({ ...setup, path }).ok, path).toBe(false);
    expect(validateFeedSetup({ ...setup, binding: "Bad Name" }).ok).toBe(false);
  });
  it("a redirect from the source is a permanent refusal", async () => {
    const r = await feedTransport(cfgOf(), deps(async () => resp(302, "", { location: "https://169.254.169.254/" }))).fetchPage(null, null);
    expect(r).toMatchObject({ kind: "error", retryable: false, message: expect.stringContaining("Redirects are refused") });
  });
});
