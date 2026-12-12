import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner" | "none";
let live: Record<string, unknown> | null;
let log: unknown[] | null;
let receipt: unknown;
const RANK = { viewer: 0, editor: 1, owner: 2 } as const;
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (eventId: string | null, min: "viewer" | "editor" | "owner") =>
    !eventId ? NextResponse.json({ ok: false }, { status: 400 }) : role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId, role },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
      q.single = async () => ({ data: live, error: live ? null : { code: "x" } });
      q.maybeSingle = async () => receipt;
      q.then = (res: (v: unknown) => void) => res(t === "activity_log" ? { data: log, error: log === null ? { code: "x" } : null } : { data: [], error: null });
      return q;
    },
  }),
}));
let enabled = false;
vi.mock("@/lib/server/live-command-receipts", async (orig) => ({ ...(await orig<object>()), receiptsEnabled: () => enabled }));

const { GET } = await import("./route");
const { GET: GET_COMMAND } = await import("../commands/[commandId]/route");
const req = (qs = "?eventId=e1") => new Request(`http://x/api/live/authority${qs}`);
const CID = "00000000-0000-4000-8000-000000000001";
const cmd = (id = CID, qs = "?eventId=e1") => GET_COMMAND(new Request(`http://x/api/live/commands/${id}${qs}`), { params: Promise.resolve({ commandId: id }) });

beforeEach(() => {
  role = "owner";
  enabled = false;
  live = { controller_id: "op-aaaa1111", controller_claimed_at: "2026-10-26T12:00:00Z", version: 9 };
  log = [{ action: "claimControl", detail: "Took control [device op-aaaa1111]", actor_name: "Ravi", created_at: "2026-10-26T12:00:00Z" }];
  receipt = { data: null, error: null };
});

describe("GET /api/live/authority", () => {
  it("observers may READ who holds the show (never cached, read-only); a non-member may not; carries the server clock and a bound holder name", async () => {
    for (const r of ["viewer", "editor"] as const) {
      role = r;
      expect((await GET(req())).status).toBe(200);
    }
    role = "none";
    expect((await GET(req())).status).toBe(404);
    role = "owner";
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const b = await res.json();
    expect(b).toMatchObject({ ok: true, controllerId: "op-aaaa1111", version: 9, holder: { name: "Ravi", bound: true }, request: null, capabilities: { receipts: false } });
    expect(Date.parse(b.serverNow)).toBeGreaterThan(Date.now() - 5000);
  });
  it("an unreadable claim log gives holder: null (unknown), never a guess", async () => {
    log = null;
    expect(await (await GET(req())).json()).toMatchObject({ ok: true, holder: null, request: null });
  });
  it("a name that belongs to a different device is not offered for this holder", async () => {
    log = [{ action: "claimControl", detail: "Took control [device op-zzzz9999]", actor_name: "Someone Else", created_at: "2026-10-26T12:00:00Z" }];
    const b = await (await GET(req())).json();
    expect(b.holder).toEqual({ name: null, bound: false });
    expect(JSON.stringify(b)).not.toContain("Someone Else");
  });
  it("a missing event is 400, an unknown one 404, and an unreadable live row 500", async () => {
    expect((await GET(req(""))).status).toBe(400);
    role = "none";
    expect((await GET(req())).status).toBe(404);
    role = "owner";
    live = null;
    expect((await GET(req())).status).toBe(500);
  });
});

describe("GET /api/live/commands/[id]", () => {
  it("says 'unavailable' while receipts are off, and never invents an answer", async () => {
    expect(await (await cmd()).json()).toMatchObject({ ok: true, status: "unavailable", reason: "receipts_off" });
  });
  it("with receipts on: applied only for the actor that sent it; anyone else sees 'not recorded'", async () => {
    enabled = true;
    receipt = { data: { command_id: CID, actor: "u1", client_id: "op-a", action: "next", payload_hash: "h", applied_version: 12, created_at: "t" }, error: null };
    expect(await (await cmd()).json()).toEqual({ ok: true, status: "applied", action: "next", appliedVersion: 12, at: "t" });
    receipt = { data: { command_id: CID, actor: "someone-else", client_id: "op-a", action: "next", payload_hash: "h", applied_version: 12, created_at: "t" }, error: null };
    expect(await (await cmd()).json()).toEqual({ ok: true, status: "not_recorded" });
    receipt = { data: null, error: null };
    expect(await (await cmd()).json()).toEqual({ ok: true, status: "not_recorded" });
    receipt = { data: null, error: { code: "42P01" } };
    expect(await (await cmd()).json()).toMatchObject({ status: "unavailable", reason: "not_installed" });
  });
  it("owner only, and a malformed id is a 400", async () => {
    role = "editor";
    expect((await cmd()).status).toBe(403);
    role = "owner";
    expect((await cmd("nope")).status).toBe(400);
  });
});
