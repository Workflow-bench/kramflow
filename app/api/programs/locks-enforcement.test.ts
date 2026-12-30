import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-066/058/059: every cue-writing route honours another editor's lock (423, naming the holder) and the bulk route can apply the unlocked rows
// while REPORTING the locked ones. Real handlers over the in-memory model; NOT Postgres.
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
let actor = "u-bo";
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: actor, eventId, role: "editor" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
const patch = await import("./[id]/route");
const bulk = await import("./bulk/route");
const move = await import("./move/route");
const swap = await import("./swap/route");
const cancel = await import("./[id]/cancel/route");
const req = (body: unknown, method = "POST") => new Request("http://x", { method, body: JSON.stringify(body) });
const out = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
  fake.reset();
  rpcCalls.length = 0;
  actor = "u-bo";
  for (const fn of ["bulk_update_programs", "bulk_move_programs_to_partition", "delete_program", "move_program", "swap_program_order"]) fake.rpcHandlers[fn] = (args) => (rpcCalls.push({ fn, args }), { data: [], error: null });
  fake.seed("programs", ["c1", "c2", "c3"].map((id) => ({ id, event_id: "e1", name: id, version: 1, status: "confirmed" })));
  fake.seed("partitions", [{ id: "sec", event_id: "e1" }]);
  fake.seed("program_locks", [{ program_id: "c1", event_id: "e1", owner_user_id: "u-ana", owner_name: "Ana", reason: "rewriting the opening", created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString() }]);
});

describe("a lock held by someone else stops every write to that cue", () => {
  it("edit (PATCH), delete, move, swap and cancel answer 423 naming the holder, and call nothing", async () => {
    const e = await out(await patch.PATCH(req({ eventId: "e1", version: 1, name: "New name" }, "PATCH"), { params: Promise.resolve({ id: "c1" }) }));
    expect(e).toMatchObject({ status: 423, code: "locked", locks: [{ programId: "c1", ownerName: "Ana", reason: "rewriting the opening" }] });
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c1" }) }))).status).toBe(423);
    expect((await out(await move.POST(req({ eventId: "e1", id: "c1", afterId: null })))).status).toBe(423);
    expect((await out(await swap.POST(req({ eventId: "e1", idA: "c1", idB: "c2" })))).status).toBe(423);
    expect((await out(await cancel.POST(req({ eventId: "e1", reason: "speaker withdrew", version: 1 }), { params: Promise.resolve({ id: "c1" }) }))).status).toBe(423);
    expect(rpcCalls).toEqual([]);
    expect(fake.rows("programs").find((r) => r.id === "c1")).toMatchObject({ name: "c1", version: 1 });
  });
  it("another cue is unaffected, and the holder is not blocked by their own lock", async () => {
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c2" }) }))).status).toBe(200);
    actor = "u-ana";
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c1" }) }))).status).toBe(200);
    // the delete is the one transactional function (delete_program_to_trash); both cues are gone, the third is untouched
    expect(fake.rows("programs").map((r) => r.id)).toEqual(["c3"]);
    expect(fake.rows("program_trash").map((r) => r.program_id).sort()).toEqual(["c1", "c2"]);
  });
  it("an expired lock blocks nothing", async () => {
    Object.assign(fake.rows("program_locks")[0], { expires_at: new Date(Date.now() - 1000).toISOString() });
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c1" }) }))).status).toBe(200);
  });
  it("without the lock table nothing is locked (the routes work as before)", async () => {
    fake.missing.add("program_locks");
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c1" }) }))).status).toBe(200);
  });
  it("a failed lock check refuses the write rather than assuming it is free", async () => {
    fake.failing.add("program_locks");
    expect((await out(await patch.DELETE(new Request("http://x?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c2" }) }))).status).toBe(503);
    expect(rpcCalls).toEqual([]);
  });
});

describe("bulk edit with locked rows (KF-058, KF-059)", () => {
  it("by default a locked row refuses the whole request (423, with the locks), applying nothing", async () => {
    const r = await out(await bulk.PATCH(req({ eventId: "e1", ids: ["c1", "c2", "c3"], field: "status", value: "draft" }, "PATCH")));
    expect(r).toMatchObject({ status: 423, code: "locked", locks: [{ programId: "c1", ownerName: "Ana" }] });
    expect(rpcCalls).toEqual([]);
  });
  it("with skipLocked the unlocked rows are applied together and the locked one is REPORTED as skipped, so only it needs retrying", async () => {
    const r = await out(await bulk.PATCH(req({ eventId: "e1", ids: ["c1", "c2", "c3"], field: "status", value: "draft", skipLocked: true }, "PATCH")));
    expect(r).toMatchObject({ status: 200, applied: 2, skipped: [{ programId: "c1", ownerName: "Ana", reason: "rewriting the opening" }] });
    expect(rpcCalls).toHaveLength(1);
    expect((rpcCalls[0].args.p_ids as string[]).sort()).toEqual(["c2", "c3"]);
  });
  it("if every row is locked and skipLocked is set, nothing is applied and all are reported", async () => {
    const r = await out(await bulk.PATCH(req({ eventId: "e1", ids: ["c1"], field: "status", value: "draft", skipLocked: true }, "PATCH")));
    expect(r).toMatchObject({ status: 200, applied: 0 });
    expect(r.skipped).toHaveLength(1);
    expect(rpcCalls).toEqual([]);
  });
  it("a section move is covered the same way", async () => {
    const r = await out(await bulk.PATCH(req({ eventId: "e1", ids: ["c1", "c2"], partitionId: "sec" }, "PATCH")));
    expect(r.status).toBe(423);
    const ok = await out(await bulk.PATCH(req({ eventId: "e1", ids: ["c1", "c2"], partitionId: "sec", skipLocked: true }, "PATCH")));
    expect(ok).toMatchObject({ status: 200, applied: 1 });
    expect(rpcCalls[0].args.p_ids).toEqual(["c2"]);
  });
});
