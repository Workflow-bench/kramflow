import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Route contract only: the database function is a stand-in. The function itself is exercised on a real database by
// supabase/tests/event_delete_transfer.sql and the two-session races.
let role: "viewer" | "editor" | "owner";
let rpc: { data: unknown; error: { code: string } | null };
const rpcCalls: [string, Record<string, unknown>][] = [];
const TARGET = "22222222-2222-4222-8222-222222222222";
const OP = "33333333-3333-4333-8333-333333333333";
const HASH = "a".repeat(32);
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, min: string) => (role !== "owner" && min === "owner" ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "me", eventId: e, role }),
}));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Priya" }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ rpc: async (n: string, a: Record<string, unknown>) => (rpcCalls.push([n, a]), rpc) }) }));
const { GET, POST } = await import("./route");
const ctx = { params: Promise.resolve({ eventId: "e1" }) };
const post = (b: unknown) => POST(new Request("http://x", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) }), ctx);
const good = { eventId: "e1", toUserId: TARGET, confirmName: "Annual Gala", targetBaseline: HASH, operationId: OP };

beforeEach(() => {
  role = "owner";
  rpc = { data: { status: "transferred", owner_id: TARGET }, error: null };
  rpcCalls.length = 0;
});

describe("transfer ownership", () => {
  it("one database call carries the actor, target, typed name and reviewed baseline; the reply is bound to the request", async () => {
    const res = await post(good);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, transferred: true, eventId: "e1", ownerId: TARGET, operationId: OP });
    expect(rpcCalls).toEqual([["transfer_event_owner_checked", { p_event_id: "e1", p_from: "me", p_to: TARGET, p_name: "Annual Gala", p_target_baseline: HASH, p_actor_name: "Priya" }]]);
  });
  it("editors and viewers cannot; incomplete, wrong-event, self and unreadable requests never reach the database", async () => {
    for (const r of ["editor", "viewer"] as const) { role = r; expect((await post(good)).status).toBe(403); }
    role = "owner";
    for (const bad of ["not json", {}, { ...good, toUserId: "u2" }, { ...good, confirmName: undefined }, { ...good, targetBaseline: undefined }, { ...good, operationId: "x" }, { ...good, eventId: "e2" }]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    rpcCalls.length = 0;
    expect((await post({ ...good, toUserId: TARGET, eventId: "e2" })).status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });
  it.each([["target_not_member", 409], ["changed", 409], ["name_mismatch", 400], ["owner_email_unavailable", 409], ["not_owner", 403], ["not_found", 404]])("refusal %s is a definite %i that says nothing changed", async (status, code) => {
    rpc = { data: { status }, error: null };
    const res = await post(good);
    expect(res.status).toBe(code);
    expect((await res.json()).error).toMatch(/Nothing was changed|exactly/);
  });
  it("missing function: 501; lock failure: 409; any other failure or odd answer: 500 that does not claim nothing changed", async () => {
    rpc = { data: null, error: { code: "PGRST202" } };
    expect((await post(good)).status).toBe(501);
    rpc = { data: null, error: { code: "55P03" } };
    expect((await post(good)).status).toBe(409);
    for (const v of [{ data: null, error: { code: "XX000" } }, { data: { status: "transferred" }, error: null }, { data: null, error: null }]) {
      rpc = v as typeof rpc;
      const res = await post(good);
      expect(res.status).toBe(500);
      expect((await res.json()).error).not.toMatch(/Nothing was changed/);
    }
  });
  it("the member list is owner-only and strictly shaped", async () => {
    rpc = { data: { status: "ok", event_id: "e1", name: "Annual Gala", owner_id: "me", owner_email_available: true, members: [{ user_id: TARGET, email: "p@example.invalid", name: null, role: "editor", baseline: HASH }] }, error: null };
    const res = await GET(new Request("http://x"), ctx);
    expect((await res.json()).transfer.members).toHaveLength(1);
    rpc = { data: { status: "ok", event_id: "other" }, error: null };
    expect((await GET(new Request("http://x"), ctx)).status).toBe(503);
    role = "editor";
    expect((await GET(new Request("http://x"), ctx)).status).toBe(403);
  });
});
