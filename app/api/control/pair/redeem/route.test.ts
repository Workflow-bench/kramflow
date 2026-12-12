import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeControlRpcFake } from "@/lib/test/control-rpc-fake";

// Settings 08: redemption is ONE database function on the database clock under the row lock (the earlier test modelled a select-then-update). Same public contract: indistinguishable invalid codes, attempts reserved before the lookup, no credential.
const fake = makeControlRpcFake();
const reserveAttempt = vi.fn();
const refundAttempt = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/rate-limit", () => ({ getClientIp: () => "9.9.9.9", reserveAttempt, refundAttempt }));
const { POST } = await import("./route");
const post = (b: unknown) => POST(new Request("http://x", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) })).then(async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), retry: r.headers.get("retry-after"), body: await r.json() as Record<string, unknown> }));
const seed = (code: string, o: Record<string, unknown> = {}) => fake.state.pairings.push({ id: `p-${code}`, event_id: "e1", label: "Booth deck", code_hash: fake.hashOf(code), created_at: fake.state.now, expires_at: fake.state.now + 5 * 60_000, used_at: null, revoked_at: null, version: 1, attempt_id: `a-${code}`, intent: {}, ...o });
const used = (code: string) => fake.state.pairings.find((p) => p.id === `p-${code}`)!.used_at;
beforeEach(() => { fake.reset(); reserveAttempt.mockReset().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }); refundAttempt.mockReset(); });

describe("POST /api/control/pair/redeem (public; KF-320)", () => {
  it("a valid code redeems once, proves the pairing and issues NO credential and no live effect", async () => {
    seed("123456");
    const r = await post({ code: "123456" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, label: "Booth deck", credentialIssued: false });
    expect(JSON.stringify(r.body)).not.toMatch(/token|secret|key|e1/i);
    expect(r.cache).toBe("no-store");
    expect(refundAttempt).toHaveBeenCalledTimes(1);
    expect(used("123456")).not.toBeNull();
    expect(fake.state.armings).toHaveLength(0); // nothing armed, no live effect
    expect((await post({ code: "123456" })).status).toBe(404); // works once
  });
  it("a used, expired, revoked, wrong or unknown code answers the SAME 404 and never refunds the attempt; a wrong guess consumes nothing else", async () => {
    seed("111111", { used_at: fake.state.now });
    seed("222222", { expires_at: fake.state.now - 1000 });
    seed("555555", { revoked_at: fake.state.now });
    seed("333333");
    const answers = await Promise.all(["111111", "222222", "555555", "444444"].map((code) => post({ code })));
    for (const a of answers) expect(a).toMatchObject({ status: 404, body: { ok: false, error: "Invalid or expired code." } });
    expect(refundAttempt).not.toHaveBeenCalled();
    expect(used("333333")).toBeNull();
  });
  it("a code is judged on the DATABASE clock: the same row is valid before its expiry and invalid after, whatever this server's clock says", async () => {
    seed("123456");
    fake.state.now += 4 * 60_000; expect((await post({ code: "123456" })).status).toBe(200);
    seed("654321"); fake.state.now += 6 * 60_000; expect((await post({ code: "654321" })).status).toBe(404);
  });
  it("a code can only ever consume the row it belongs to; a revoked code cannot be redeemed even before it expires", async () => {
    seed("123456", { event_id: "e1" }); seed("999999", { event_id: "e2", label: "Other event" });
    const r = await post({ code: "999999" }); expect(r.body).toEqual({ ok: true, label: "Other event", credentialIssued: false });
    expect(used("123456")).toBeNull();
    fake.state.pairings.find((p) => p.id === "p-123456")!.revoked_at = fake.state.now;
    expect((await post({ code: "123456" })).status).toBe(404);
  });
  it("malformed bodies and codes are refused before any lookup", async () => {
    seed("123456");
    for (const b of ["not json", {}, { code: "" }, { code: "12345" }, { code: "1234567" }, { code: "12345a" }, { code: 123456 }, { code: null }]) {
      const r = await post(b);
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ ok: false, error: "Invalid or expired code." });
    }
    expect(used("123456")).toBeNull(); expect(fake.state.calls).toEqual([]);
  });
  it("attempts are reserved BEFORE the lookup, and a lockout answers 429 with Retry-After and does no lookup", async () => {
    seed("123456");
    reserveAttempt.mockResolvedValue({ allowed: false, retryAfterSeconds: 42 });
    const r = await post({ code: "123456" });
    expect(r).toMatchObject({ status: 429, retry: "42", body: { ok: false, retryAfterSeconds: 42 } });
    expect(used("123456")).toBeNull(); expect(fake.state.calls).toEqual([]);
  });
  it("two redemptions of one code at the same time: exactly one wins (the model serialises like the row lock; real contention is proved on Postgres)", async () => {
    seed("123456");
    const [a, b] = await Promise.all([post({ code: "123456" }), post({ code: "123456" })]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect(refundAttempt).toHaveBeenCalledTimes(1);
  });
  it("not installed answers like a wrong code (404); an unreadable store answers 503 and consumes nothing", async () => {
    seed("123456");
    fake.state.mode = "missing";
    expect(await post({ code: "123456" })).toMatchObject({ status: 404, body: { error: "Invalid or expired code." } });
    fake.state.mode = "broken";
    const r = await post({ code: "123456" });
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toMatch(/boom|123456/);
    fake.state.mode = "ok";
    expect(used("123456")).toBeNull();
  });
  it("an attempt that could not be counted is refused before any lookup: no code is consumed and nothing is looked up", async () => {
    reserveAttempt.mockResolvedValue({ allowed: true, retryAfterSeconds: 0, unavailable: true });
    seed("123456");
    expect((await post({ code: "123456" })).status).toBe(503);
    expect(used("123456")).toBeNull(); expect(fake.state.calls).toEqual([]); expect(refundAttempt).not.toHaveBeenCalled();
  });
});
