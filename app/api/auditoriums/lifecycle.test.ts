import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 03: the HTTP contract of Delete, Restore and the usage preview over a MODEL of the database function's answers. The decision itself (usage, version, name collision, locking) lives in SQL and is
// proved by supabase/tests/auditorium_delete_restore.sql and the real two-session race, not here.
const m = vi.hoisted(() => ({ role: "editor" as "owner" | "editor" | "viewer" | "none", rpc: { data: null as unknown, error: null as null | { code?: string; message?: string } }, calls: [] as Array<{ fn: string; args: Record<string, unknown> }>, usageRows: [] as unknown[], usageCount: 0 as number | null, usageErr: false, room: true }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string | null, need: string) => {
    if (!e || m.role === "none") return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    if (need === "editor" && m.role === "viewer") return NextResponse.json({ ok: false, error: "No" }, { status: 403 });
    return { eventId: e, userId: "u1", role: m.role };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { m.calls.push({ fn, args }); return m.rpc; },
    from: (t: string) => {
      const q: Record<string, unknown> = { select: () => q, eq: () => q, order: () => q, limit: () => q, in: () => q };
      q.maybeSingle = async () => ({ data: m.room ? { id: "x" } : null, error: null });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve(t === "programs" ? { data: m.usageRows, count: m.usageCount, error: m.usageErr ? { message: "boom" } : null } : { data: [], error: null }).then(res);
      return q;
    },
  }),
}));
const { POST: DEL } = await import("./[id]/delete/route");
const { POST: RES } = await import("./[id]/restore/route");
const { GET: USAGE } = await import("./[id]/usage/route");
const EV = "e1";
const ID = "00000000-0000-4000-8000-0000000000aa";
const row = (o: Record<string, unknown> = {}) => ({ id: ID, event_id: EV, name: "Main Hall", version: 2, deleted_at: "2026-11-12T10:00:00Z", ...o });
const call = (fn: typeof DEL, b: unknown, id = ID) => fn(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), { params: Promise.resolve({ id }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { m.role = "editor"; m.rpc = { data: null, error: null }; m.calls = []; m.usageRows = []; m.usageCount = 0; m.usageErr = false; m.room = true; });

describe("POST delete / restore", () => {
  it("delete: the stored deleted room is the answer, and the database function is called with the exact event, room and baseline", async () => {
    m.rpc.data = { status: "deleted", row: row() };
    const r = await call(DEL, { eventId: EV, expected_version: 1 });
    expect(r).toMatchObject({ status: 200, ok: true, auditorium: { id: ID, version: 2 } });
    expect(m.calls).toEqual([{ fn: "delete_auditorium", args: { p_event_id: EV, p_id: ID, p_expected_version: 1 } }]);
  });
  it("a success whose row does not state the matching deletion state is a 500 that claims nothing", async () => {
    const noKey = (o: Record<string, unknown>) => { const r: Record<string, unknown> = { ...o }; delete r.deleted_at; return r; };
    m.rpc.data = { status: "restored", row: noKey(row({ version: 3 })) };
    expect(await call(RES, { eventId: EV, expected_version: 2 })).toMatchObject({ status: 500, ok: false });
    m.rpc.data = { status: "restored", row: row({ version: 3 }) }; // still carries a deletion time: contradicts "restored"
    expect(await call(RES, { eventId: EV, expected_version: 2 })).toMatchObject({ status: 500, ok: false });
    m.rpc.data = { status: "deleted", row: noKey(row()) };
    expect(await call(DEL, { eventId: EV, expected_version: 1 })).toMatchObject({ status: 500, ok: false });
    m.rpc.data = { status: "deleted", row: row({ deleted_at: null }) };
    expect(await call(DEL, { eventId: EV, expected_version: 1 })).toMatchObject({ status: 500, ok: false });
    m.rpc.data = { status: "restored", row: row({ deleted_at: null, version: 3 }) }; // positive control: explicit null
    expect(await call(RES, { eventId: EV, expected_version: 2 })).toMatchObject({ status: 200, ok: true, auditorium: { deleted_at: null } });
  });
  it("restore passes allow_duplicate only when it is exactly true", async () => {
    m.rpc.data = { status: "restored", row: row({ deleted_at: null, version: 3 }) };
    await call(RES, { eventId: EV, expected_version: 2, allow_duplicate: "yes" });
    await call(RES, { eventId: EV, expected_version: 2, allow_duplicate: true });
    expect(m.calls.map((c) => c.args.p_allow_duplicate)).toEqual([false, true]);
  });
  it("every refusal keeps its own code and the room as stored, and is a 409 (never a success)", async () => {
    const cases: Array<[string, Record<string, unknown>, string, number | null]> = [
      ["in_use", { uses: 3, row: row({ deleted_at: null, version: 1 }) }, "auditorium_in_use", 409],
      ["conflict", { row: row({ deleted_at: null, version: 4 }) }, "auditorium_conflict", 409],
      ["already_deleted", { row: row() }, "auditorium_already_deleted", 409],
      ["not_deleted", { row: row({ deleted_at: null }) }, "auditorium_not_deleted", 409],
      ["name_in_use", { duplicates: 1, row: row() }, "auditorium_name_in_use", 409],
    ];
    for (const [status, extra, code, http] of cases) {
      m.rpc.data = { status, ...extra };
      const r = await call(DEL, { eventId: EV, expected_version: 1 });
      expect(r.status).toBe(http);
      expect(r).toMatchObject({ ok: false, code });
      expect(r.current?.id).toBe(ID);
    }
    m.rpc.data = { status: "in_use", uses: 3, row: row({ deleted_at: null }) };
    expect((await call(DEL, { eventId: EV, expected_version: 1 })).error).toMatch(/3 cues/);
  });
  it("not found is a 404 and an unknown or malformed function answer is a 500 that claims nothing", async () => {
    m.rpc.data = { status: "not_found" };
    expect((await call(DEL, { eventId: EV, expected_version: 1 })).status).toBe(404);
    for (const bad of [{ status: "weird" }, null, { status: "deleted" }, { status: "deleted", row: { id: "x" } }, "ok"]) {
      m.rpc.data = bad;
      const r = await call(DEL, { eventId: EV, expected_version: 1 });
      expect(r.status).toBe(500);
      expect(r.ok).toBe(false);
    }
    m.rpc = { data: null, error: { code: "XX000", message: "boom" } };
    expect((await call(DEL, { eventId: EV, expected_version: 1 })).status).toBe(500);
  });
  it("a database without the function is not enabled (501), never a guess", async () => {
    m.rpc = { data: null, error: { code: "PGRST202", message: "Could not find the function public.delete_auditorium" } };
    const r = await call(DEL, { eventId: EV, expected_version: 1 });
    expect(r).toMatchObject({ status: 501, code: "disabled" });
  });
  it("needs a baseline, a UUID room and an object body; nothing reaches the database otherwise", async () => {
    expect((await call(DEL, { eventId: EV })).code).toBe("baseline_required");
    expect((await call(DEL, { eventId: EV, expected_version: "1" })).status).toBe(400);
    expect((await call(DEL, { eventId: EV, expected_version: 0 })).status).toBe(400);
    expect((await call(DEL, { eventId: EV, expected_version: 1 }, "not-a-uuid")).status).toBe(404);
    expect((await call(RES, [])).status).toBe(400);
    expect(m.calls).toHaveLength(0);
  });
  it("a viewer and an outsider cannot delete or restore", async () => {
    m.role = "viewer"; expect((await call(DEL, { eventId: EV, expected_version: 1 })).status).toBe(403); expect((await call(RES, { eventId: EV, expected_version: 1 })).status).toBe(403);
    m.role = "none"; expect((await call(DEL, { eventId: EV, expected_version: 1 })).status).toBe(404);
    expect(m.calls).toHaveLength(0);
  });
});

describe("GET usage", () => {
  const get = (e: string | null = EV) => USAGE(new Request(`http://x/api/auditoriums/${ID}/usage${e ? `?eventId=${e}` : ""}`), { params: Promise.resolve({ id: ID }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
  it("reports the true count and the first cues; a viewer may read it", async () => {
    m.role = "viewer"; m.usageCount = 12; m.usageRows = [{ id: "c1", name: "Keynote", session_id: null, sort_order: 1 }];
    const r = await get();
    expect(r).toMatchObject({ status: 200, ok: true, uses: 12 });
    expect(r.cues).toEqual([{ id: "c1", name: "Keynote", session_id: null, show_label: null }]);
  });
  it("an unreadable count is a failure, never 0", async () => {
    m.usageCount = null; expect((await get()).status).toBe(503);
    m.usageCount = 0; m.usageErr = true; expect((await get()).status).toBe(503);
  });
  it("an outsider and a missing room are refused", async () => {
    m.role = "none"; expect((await get()).status).toBe(404);
    m.role = "editor"; m.room = false; expect((await get()).status).toBe(404);
  });
});
