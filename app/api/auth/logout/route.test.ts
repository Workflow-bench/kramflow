import { describe, it, expect, vi, beforeEach } from "vitest";

const signOut = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { signOut } }),
}));

import { POST } from "./route";

beforeEach(() => {
  signOut.mockReset();
});

describe("POST /api/auth/logout", () => {
  it("reports ok only when signOut succeeds, names the local scope, and is no-store", async () => {
    signOut.mockResolvedValue({ error: null });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, scope: "local" });
  });
  it("asks the sign-in service for the LOCAL scope explicitly (the library default is global, which would end the account's other sessions)", async () => {
    signOut.mockResolvedValue({ error: null });
    await POST();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });
  it("reports failure, not success, when signOut errors", async () => {
    signOut.mockResolvedValue({ error: { message: "network down" } });
    const res = await POST();
    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
  });
});
