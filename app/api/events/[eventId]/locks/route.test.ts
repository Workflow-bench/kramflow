import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-066 over the in-memory model: real handlers and lock logic; NOT Postgres (no RLS, no real expiry clock).
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
let actor = { userId: "u-ana", role: "editor" as "owner" | "editor" | "viewer" };
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse: R } = await import("next/server");
  return { requireEventAccess: async (eventId: string, min: string) => (actor.role === "viewer" && min !== "viewer" ? R.json({ ok: false }, { status: 403 }) : { userId: actor.userId, eventId, role: actor.role }) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const names: Record<string, string> = { "u-ana": "Ana", "u-bo": "Bo", "u-owner": "Owen" };
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => names[id] ?? "Someone" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_c: unknown, _e: string, _u: string, action: string) => void logged.push(action) }));
const logged: string[] = [];
const route = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const call = async (m: "GET" | "POST" | "DELETE", body?: unknown) => {
  const r = await (route[m] as (r: Request, c: typeof P) => Promise<Response>)(new Request("http://x", { method: m, ...(body ? { body: JSON.stringify(body) } : {}) }), P);
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
beforeEach(() => {
  fake.reset();
  logged.length = 0;
  fake.seed("programs", [{ id: "c1", event_id: "e1" }, { id: "c2", event_id: "e1" }, { id: "x1", event_id: "other" }]);
  actor = { userId: "u-ana", role: "editor" };
});

describe("row locks over the route", () => {
  it("an editor locks a cue with a reason; everyone can read the lock; it names owner, reason and time left", async () => {
    const r = await call("POST", { programId: "c1", reason: "rewriting the opening", minutes: 15 });
    expect(r).toMatchObject({ status: 200, lock: { programId: "c1", ownerName: "Ana", mine: true, reason: "rewriting the opening" } });
    expect(r.lock.minutesLeft).toBeGreaterThanOrEqual(14);
    actor = { userId: "u-bo", role: "viewer" };
    const g = await call("GET");
    expect(g.locks).toHaveLength(1);
    expect(g.locks[0]).toMatchObject({ ownerName: "Ana", mine: false });
  });
  it("a viewer cannot lock; a missing reason, an over-long lock and a cue from another event are refused", async () => {
    actor = { userId: "u-bo", role: "viewer" };
    expect((await call("POST", { programId: "c1", reason: "x is long enough" })).status).toBe(403);
    actor = { userId: "u-ana", role: "editor" };
    expect((await call("POST", { programId: "c1", reason: "ab" })).status).toBe(400);
    expect((await call("POST", { programId: "c1", reason: "long enough", minutes: 31 })).status).toBe(400);
    expect((await call("POST", { programId: "x1", reason: "long enough" })).status).toBe(404);
    expect(fake.rows("program_locks")).toHaveLength(0);
  });
  it("a second editor cannot take a held lock (423, naming the holder); the holder can extend their own", async () => {
    await call("POST", { programId: "c1", reason: "first reason", minutes: 5 });
    actor = { userId: "u-bo", role: "editor" };
    expect(await call("POST", { programId: "c1", reason: "second reason" })).toMatchObject({ status: 423, code: "held", lock: { ownerName: "Ana" } });
    actor = { userId: "u-ana", role: "editor" };
    const ext = await call("POST", { programId: "c1", reason: "first reason", minutes: 20 });
    expect(ext.status).toBe(200);
    expect(ext.lock.minutesLeft).toBeGreaterThan(5);
    expect(fake.rows("program_locks")).toHaveLength(1);
  });
  it("an expired lock is free: another editor takes it", async () => {
    fake.seed("program_locks", [{ program_id: "c1", event_id: "e1", owner_user_id: "u-ana", owner_name: "Ana", reason: "old", created_at: "2020-01-01T00:00:00Z", expires_at: "2020-01-01T00:10:00Z" }]);
    actor = { userId: "u-bo", role: "editor" };
    expect((await call("POST", { programId: "c1", reason: "my turn now" })).status).toBe(200);
    expect(fake.rows("program_locks")[0].owner_user_id).toBe("u-bo");
  });
  it("only the holder releases; an editor cannot release another's; the event owner can only with force, and that is recorded", async () => {
    await call("POST", { programId: "c1", reason: "holding it" });
    actor = { userId: "u-bo", role: "editor" };
    expect(await call("DELETE", { programId: "c1" })).toMatchObject({ status: 403, code: "forbidden" });
    actor = { userId: "u-owner", role: "owner" };
    expect((await call("DELETE", { programId: "c1" })).status).toBe(403); // not deliberate
    expect(fake.rows("program_locks")).toHaveLength(1);
    expect(await call("DELETE", { programId: "c1", force: true })).toMatchObject({ status: 200, by: "owner" });
    expect(logged).toContain("lockForceRelease");
    expect(fake.rows("program_locks")).toHaveLength(0);
    actor = { userId: "u-ana", role: "editor" };
    await call("POST", { programId: "c2", reason: "mine again" });
    expect(await call("DELETE", { programId: "c2" })).toMatchObject({ status: 200, by: "holder" });
  });
  it("one person can hold only so many locks (bounded)", async () => {
    for (let i = 0; i < 25; i++) fake.seed("programs", [{ id: `p${i}`, event_id: "e1" }]);
    for (let i = 0; i < 25; i++) expect((await call("POST", { programId: `p${i}`, reason: "bulk edit lock" })).status).toBe(200);
    fake.seed("programs", [{ id: "extra", event_id: "e1" }]);
    expect(await call("POST", { programId: "extra", reason: "one too many" })).toMatchObject({ status: 409, code: "too_many" });
  });
  it("without the table the routes say so: GET enabled:false, POST 501, nothing pretends to be locked", async () => {
    fake.missing.add("program_locks");
    expect(await call("GET")).toMatchObject({ status: 200, enabled: false, locks: [] });
    expect(await call("POST", { programId: "c1", reason: "long enough" })).toMatchObject({ status: 501, code: "disabled" });
  });
});
