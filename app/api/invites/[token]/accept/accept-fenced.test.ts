import { beforeEach, describe, expect, it, vi } from "vitest";

// Settings 04: accepting an invitation through the database's fenced function. The decision itself (pending, not expired, addressed to this account, race against revoke/resend, stale grants) is made in SQL and is
// proved by supabase/tests/collaborators_membership_safety.sql and the two-session race script; this file proves how the route turns each answer into an HTTP answer and that nothing is decided in the route.
const m = vi.hoisted(() => ({ user: null as null | Record<string, unknown>, rpc: { data: null as unknown, error: null as null | { code?: string; message?: string } }, calls: [] as Array<Record<string, unknown>>, updates: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getUser: async () => ({ data: { user: m.user } }) } }),
  supabaseAdmin: () => ({
    rpc: async (_fn: string, args: Record<string, unknown>) => { m.calls.push(args); return m.rpc; },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "event-a", name: "Northwind" }, error: null }) }) }), update: () => { m.updates++; return {}; } }),
  }),
}));
vi.mock("@/lib/server/collaborator-invites", () => ({ resolveInvite: vi.fn() }));
const { POST } = await import("./route");
const call = () => POST(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ token: "tok" }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { m.user = { id: "u1", email: "Collab@Example.com", app_metadata: {} }; m.rpc = { data: null, error: null }; m.calls = []; m.updates = 0; });

describe("accept through the fenced function", () => {
  it("passes the token, the signed-in account and its address; the route writes nothing itself", async () => {
    m.rpc.data = { status: "accepted", event_id: "event-a" };
    expect(await call()).toMatchObject({ status: 200, ok: true, eventId: "event-a", eventName: "Northwind" });
    expect(m.calls).toEqual([{ p_token: "tok", p_user_id: "u1", p_email: "Collab@Example.com" }]);
    expect(m.updates).toBe(0);
  });
  it.each([
    ["not_found", 404, /revoked or replaced/], ["expired", 404, /expired/], ["already_accepted", 404, /already been accepted/], ["already_member", 409, /already a collaborator/], ["wrong_account", 403, /sent to/],
  ])("%s keeps its own honest answer", async (status, http, text) => {
    m.rpc.data = { status, invited_email: "collab@example.com" };
    const r = await call();
    expect(r.status).toBe(http);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(text as RegExp);
  });
  it("a database error or an unknown answer is a 500 that claims nothing", async () => {
    m.rpc = { data: null, error: { code: "XX000", message: "boom" } };
    expect((await call()).status).toBe(500);
    m.rpc = { data: { status: "surprise" }, error: null };
    expect((await call()).status).toBe(500);
  });
  it("a must-change-password session is refused before the database is asked", async () => {
    m.user = { id: "u1", email: "c@example.com", app_metadata: { must_change_password: true } };
    expect((await call()).status).toBe(403);
    expect(m.calls).toHaveLength(0);
  });
  it("an anonymous caller is 401", async () => {
    m.user = null;
    expect((await call()).status).toBe(401);
    expect(m.calls).toHaveLength(0);
  });
});
