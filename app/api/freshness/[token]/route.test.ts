import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { makeFreshnessToken, readFreshnessToken } from "@/lib/server/freshness-token";

const fake = makeReadinessFake();
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const listIssues = vi.fn();
vi.mock("@/lib/server/plan-issues", () => ({ listIssues: (...a: unknown[]) => listIssues(...a) }));
const route = await import("./route");
const EVENT = "11111111-1111-1111-1111-111111111111";
const get = async (token: string) => { const r = await route.GET(new Request("http://x"), { params: Promise.resolve({ token }) }); return { status: r.status, cache: r.headers.get("Cache-Control"), ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { process.env.KRAMFLOW_FRESHNESS_SECRET = "s3cret"; delete process.env.KRAMFLOW_FRESHNESS_SECRET_PREVIOUS; listIssues.mockReset(); });

describe("print freshness QR (KF-367)", () => {
  it("answers current, newer or unknown, never cached, and exposes only version numbers", async () => {
    const t = makeFreshnessToken({ eventId: EVENT, issue: 3, pack: "full" })!;
    listIssues.mockResolvedValue({ ok: true, value: [{ versionNumber: 3 }] });
    expect(await get(t)).toMatchObject({ status: 200, state: "current", cache: "no-store", issue: 3, latest: 3 });
    listIssues.mockResolvedValue({ ok: true, value: [{ versionNumber: 4 }, { versionNumber: 3 }] });
    const n = await get(t);
    expect(n).toMatchObject({ state: "newer", latest: 4 });
    expect(Object.keys(n).sort()).toEqual(["cache", "issue", "latest", "ok", "state", "status", "text"]);
    listIssues.mockResolvedValue({ ok: false });
    expect((await get(t)).state).toBe("unknown");
  });
  it("rejects forged, tampered and widened tokens; rotation keeps old paper valid", async () => {
    const t = makeFreshnessToken({ eventId: EVENT, issue: 3, pack: "full" })!;
    expect((await get(t.slice(0, -2) + "xx")).status).toBe(404);
    const [body] = t.split(".");
    expect((await get(`${body}.`)).status).toBe(404);
    expect(readFreshnessToken(t, ["other"])).toBeNull();
    process.env.KRAMFLOW_FRESHNESS_SECRET = "new"; process.env.KRAMFLOW_FRESHNESS_SECRET_PREVIOUS = "s3cret";
    listIssues.mockResolvedValue({ ok: true, value: [{ versionNumber: 3 }] });
    expect((await get(t)).state).toBe("current");
  });
  it("is disabled without the secret, and makes no token", async () => {
    delete process.env.KRAMFLOW_FRESHNESS_SECRET;
    expect(makeFreshnessToken({ eventId: EVENT, issue: 1, pack: "full" })).toBeNull();
    expect((await get("a.b")).status).toBe(404);
    process.env.KRAMFLOW_FRESHNESS_SECRET = "s3cret";
    expect(makeFreshnessToken({ eventId: "bad id", issue: 1, pack: "full" })).toBeNull();
    expect(makeFreshnessToken({ eventId: EVENT, issue: 0, pack: "full" })).toBeNull();
  });
});
