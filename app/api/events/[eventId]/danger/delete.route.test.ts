import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Positive counterparts of the Settings 12 audit's route counterexamples. Route contract only (stand-in database); the
// real owner, baseline and safety checks are exercised on a real database by supabase/tests/event_delete_transfer.sql.
let role: "viewer" | "editor" | "owner";
let rpc: { data: unknown; error: { code: string } | null };
const rpcCalls: [string, Record<string, unknown>][] = [];
const tableDeletes: string[] = [];
const OP = "33333333-3333-4333-8333-333333333333";
const HASH = "b".repeat(32);
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, min: string) => (role !== "owner" && min === "owner" ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "me", eventId: e, role }),
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (n: string, a: Record<string, unknown>) => (rpcCalls.push([n, a]), rpc),
    from: (t: string) => ({ delete: () => { tableDeletes.push(t); return { eq: async () => ({ error: null }) }; } }),
  }),
}));
const { DELETE } = await import("../route");
const { GET } = await import("./route");
const ctx = { params: Promise.resolve({ eventId: "e1" }) };
const send = (b?: unknown) => DELETE(new Request("http://x", { method: "DELETE", ...(b === undefined ? {} : { body: JSON.stringify(b) }) }), ctx);
const good = { eventId: "e1", confirmName: "Gala", baseline: HASH, operationId: OP };

beforeEach(() => { role = "owner"; rpc = { data: { status: "deleted", event_id: "e1" }, error: null }; rpcCalls.length = 0; tableDeletes.length = 0; });

describe("DELETE event", () => {
  it("requires the confirmation and the matching event; never deletes the table row itself", async () => {
    for (const bad of [undefined, {}, { ...good, confirmName: undefined }, { ...good, baseline: undefined }, { ...good, operationId: "1" }, { ...good, eventId: "e2" }]) {
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(rpcCalls).toEqual([]);
    expect(tableDeletes).toEqual([]);
  });
  it("one checked database call with the actor, name and baseline; the acknowledgement is bound to the operation", async () => {
    const res = await send(good);
    expect(await res.json()).toEqual({ ok: true, deleted: true, eventId: "e1", operationId: OP });
    expect(rpcCalls).toEqual([["delete_event_checked", { p_event_id: "e1", p_actor: "me", p_name: "Gala", p_baseline: HASH }]]);
    expect(tableDeletes).toEqual([]);
  });
  it.each([["not_found", 404], ["not_owner", 403], ["name_mismatch", 400], ["changed", 409], ["unsafe", 409]])("%s is a definite %i, never success", async (status, code) => {
    rpc = { data: { status, blockers: ["show_live"] }, error: null };
    const res = await send(good);
    expect(res.status).toBe(code);
    expect((await res.json()).ok).toBe(false);
  });
  it("missing function 501, aborted transaction 409, anything else 500 without claiming either outcome", async () => {
    rpc = { data: null, error: { code: "PGRST202" } };
    expect((await send(good)).status).toBe(501);
    rpc = { data: null, error: { code: "40P01" } };
    expect((await send(good)).status).toBe(409);
    for (const v of [{ data: null, error: { code: "XX000" } }, { data: {}, error: null }]) { rpc = v as typeof rpc; const r = await send(good); expect(r.status).toBe(500); expect((await r.json()).error).toMatch(/not confirmed/); }
  });
  it("editors and viewers are refused before the database; the preview is owner-only and unreadable counts are an error", async () => {
    role = "editor";
    expect((await send(good)).status).toBe(403);
    expect((await GET(new Request("http://x"), ctx)).status).toBe(403);
    expect(rpcCalls).toEqual([]);
    role = "owner";
    rpc = { data: { status: "ok", event_id: "e1", name: "Gala", event_date: null, venue: null, baseline: HASH, impact: { programs: -1 }, blockers: [], checks: { runs: true, device_control: true } }, error: null };
    expect((await GET(new Request("http://x"), ctx)).status).toBe(503);
  });
});
