import { beforeEach, describe, expect, it, vi } from "vitest";

// Settings 07: the control gate, tested through the REAL credential helper (not a mock of it) with a new read-only key (wrong scope) and an isolated legacy control key (authenticated, then coming_soon).
// Strengthens the existing route.test.ts; it does not replace it. All four action routes: none can reach a live handler, a live_state read or any write, including no-op and lease-collision situations.
vi.mock("server-only", () => ({}));
const runLiveAction = vi.fn(); const from = vi.fn(); const rpcCalls: string[] = []; let keys: Record<string, { scopes: string[]; event: string }>;
vi.mock("@/lib/server/live-action", () => ({ runLiveAction }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({ from, rpc: async (fn: string, a: { p_hash?: string; p_event?: string; p_scope?: string }) => {
    rpcCalls.push(fn);
    if (fn !== "integration_credential_authenticate") return { data: null, error: null };
    const k = keys[a.p_hash!]; return { data: k && k.event === a.p_event && k.scopes.includes(a.p_scope!) ? { status: "ok", id: "c1", event_id: k.event, label: "k" } : { status: "denied" }, error: null };
  } }),
}));
const { POST } = await import("./route");
const { hashIntegrationToken } = await import("@/lib/server/integration-credentials");
const { resetRateLimitsForTests } = await import("@/lib/server/api-rate-limit");
const READONLY = "kf_live_" + "r".repeat(43), LEGACY = "kf_live_" + "l".repeat(43), OTHER = "kf_live_" + "o".repeat(43);
const post = (action: string, token?: string, event = "e1") => POST(new Request(`http://x/api/v1/events/${event}/actions/${action}`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} }), { params: Promise.resolve({ eventId: event, action }) });
beforeEach(() => { runLiveAction.mockReset(); from.mockReset(); rpcCalls.length = 0; resetRateLimitsForTests();
  keys = { [hashIntegrationToken(READONLY)]: { scopes: ["state:read"], event: "e1" }, [hashIntegrationToken(LEGACY)]: { scopes: ["state:read", "live:control"], event: "e1" }, [hashIntegrationToken(OTHER)]: { scopes: ["state:read", "live:control"], event: "e2" } }; });

describe.each(["start", "hold", "resume", "next"])("POST /actions/%s", (action) => {
  it("a new read-only key is refused 401 (wrong scope) and never dispatches", async () => { const r = await post(action, READONLY); expect(r.status).toBe(401); expect(runLiveAction).not.toHaveBeenCalled(); expect(from).not.toHaveBeenCalled(); });
  it("an isolated legacy control key authenticates but is still 403 coming_soon: no dispatch, no live_state read, no write", async () => {
    const r = await post(action, LEGACY);
    expect(r.status).toBe(403); expect((await r.json()).code).toBe("coming_soon");
    expect(runLiveAction).not.toHaveBeenCalled(); expect(from).not.toHaveBeenCalled();
    expect(rpcCalls.filter((f) => f !== "integration_credential_authenticate" && f !== "integration_credential_touch")).toEqual([]); // only credential metadata, never a show write
  });
  it("a legacy control key of ANOTHER event, a missing key and a malformed key are 401, not coming_soon", async () => {
    for (const t of [OTHER, undefined, "kf_live_short"]) { const r = await post(action, t); expect(r.status).toBe(401); }
    expect(runLiveAction).not.toHaveBeenCalled();
  });
  it("even a lease/no-op/clientId collision situation cannot reach the live handler", async () => {
    from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { paused_at: "x", controller_id: "integration:c1", controller_claimed_at: new Date().toISOString() }, error: null }) }) }) });
    const r = await post(action, LEGACY);
    expect(r.status).toBe(403); expect(runLiveAction).not.toHaveBeenCalled(); expect(from).not.toHaveBeenCalled();
  });
});
