import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const ACC = "11111111-1111-4111-8111-111111111111", ATT = "22222222-2222-4222-8222-222222222222";
const s = vi.hoisted(() => ({ signedIn: true, signOut: vi.fn(), getUserCalls: 0 }));
vi.mock("@/lib/server/require-auth", () => ({ requireAuthUser: async () => { s.getUserCalls++; return s.signedIn ? { user: { id: "11111111-1111-4111-8111-111111111111" } } : NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 }); } }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => ({ auth: { signOut: s.signOut } }) }));
const { POST } = await import("./route");
const req = (b: unknown, raw?: string) => new Request("http://x/api/auth/logout-all", { method: "POST", body: raw ?? JSON.stringify(b) });
const good = { confirm: "sign-out-everywhere", accountId: ACC, attemptId: ATT };
beforeEach(() => { s.signedIn = true; s.signOut.mockReset(); s.signOut.mockResolvedValue({ error: null }); });

describe("POST /api/auth/logout-all (Settings 10)", () => {
  it("ends every session with the EXPLICIT global scope and answers a strict, no-store acknowledgement for this account and attempt", async () => {
    const r = await POST(req(good));
    expect(s.signOut).toHaveBeenCalledTimes(1);
    expect(s.signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(r.status).toBe(200); expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: true, scope: "global", accountId: ACC, attemptId: ATT });
  });
  it("accepts no other account, scope or shape, and signs nothing out for them", async () => {
    for (const b of [{ ...good, accountId: "33333333-3333-4333-8333-333333333333" }]) { const r = await POST(req(b)); expect(r.status).toBe(409); expect(r.headers.get("Cache-Control")).toBe("no-store"); }
    for (const b of [{}, { ...good, confirm: "yes" }, { ...good, attemptId: "x" }, { ...good, attemptId: undefined }, { ...good, accountId: 5 }, { ...good, scope: "others" }, [good], null]) {
      const r = await POST(req(b)); if ((b as { scope?: string } | null)?.scope === "others") { expect(r.status).toBe(200); continue; } expect(r.status).toBe(400);
    }
    expect((await POST(req(null, "not json"))).status).toBe(400);
    expect(s.signOut.mock.calls.every((c) => JSON.stringify(c) === JSON.stringify([{ scope: "global" }]))).toBe(true); // an unrecognised extra field never changes the scope
  });
  it("a caller who cannot be verified is refused 401 no-store before anything is read or ended", async () => {
    s.signedIn = false;
    const r = await POST(req(good));
    expect(r.status).toBe(401); expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(s.signOut).not.toHaveBeenCalled();
  });
  it("a failure from the sign-in service is a 500 that does not claim success", async () => {
    s.signOut.mockResolvedValue({ error: { message: "down" } });
    const r = await POST(req(good));
    expect(r.status).toBe(500); expect((await r.json()).ok).toBe(false);
  });
  it("R1 M2: the attempt id is only echoed, NOT a replay fence: the same attempt sent twice (or overlapping) runs the provider sign-out twice", async () => {
    await POST(req(good)); await POST(req(good));
    expect(s.signOut).toHaveBeenCalledTimes(2);
    await Promise.all([POST(req(good)), POST(req(good))]);
    expect(s.signOut).toHaveBeenCalledTimes(4);
  });
});
