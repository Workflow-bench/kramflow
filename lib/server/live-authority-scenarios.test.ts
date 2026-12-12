import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// KF-258 / KF-144 / KF-133: isolated simulated clients against the REAL handler (lib/server/live-action.ts through
// authorizeLiveCommand), one in-memory live_state (lib/server/live-fake-db.ts), and per-user roles and scoped grants. The model
// follows the route logic and the prepared SQL; it is NOT a real database, a real session system or a real network. Each
// "device" is just a user id + a client id; there are no real browsers or tokens here.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "./live-fake-db";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
type Who = { role: "owner" | "editor" | "viewer" } | "revoked";
const users: Record<string, Who> = {};
const grants: Record<string, Grant[]> = {};
let current = "u-owner";
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (eventId: string) => {
    const u = users[current];
    if (!u || u === "revoked") return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
    return { userId: current, eventId, role: u.role };
  },
}));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async (_c: unknown, _e: string, userId: string) => grants[userId] ?? [] }));
vi.mock("@/lib/server/activity-log", () => ({
  logActivity: async () => {},
  logActivityAs: async (_s: unknown, eventId: string, userId: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: userId, created_at: new Date().toISOString() }),
}));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { PATCH } = await import("@/app/api/live/route");

const A = "op-aaaa1111", B = "op-bbbb2222", A2 = "op-aaaa2222"; // A and A2: the same user's two tabs
const as = (user: string) => ((current = user), undefined);
const send = (body: Record<string, unknown>) => PATCH(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;
const callerOnShow: Grant = { role: "caller", scope: { kind: "show", id: "session-a" } };
const controllerOnShow: Grant = { role: "controller", scope: { kind: "show", id: "session-a" } };

beforeEach(() => {
  fake.reset(A);
  for (const k of Object.keys(users)) delete users[k];
  for (const k of Object.keys(grants)) delete grants[k];
  Object.assign(users, { "u-owner": { role: "owner" }, "u-a": { role: "viewer" }, "u-b": { role: "viewer" }, "u-editor": { role: "editor" }, "u-viewer": { role: "viewer" } });
  current = "u-owner";
});
afterEach(() => vi.useRealTimers());

describe("capability by command (KF-133, KF-144)", () => {
  it("a viewer and an editor can never run the show; the answer names the missing capability and nothing is written", async () => {
    for (const u of ["u-viewer", "u-editor"]) {
      as(u);
      const r = await json(await send({ action: "next", maxOrder: 5, clientId: A }));
      expect(r).toMatchObject({ status: 403, code: "capability_required", capability: "live.call" });
    }
    expect(order()).toBe(1);
    expect(db.live.version).toBe(10);
  });
  it("the owner still needs the LEASE: from a device that does not hold it, 423 (a broad role does not bypass authority)", async () => {
    as("u-owner");
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: B }))).status).toBe(423);
    expect((await json(await send({ action: "skipCue", clientId: B, reason: "Because" }))).status).toBe(423);
    expect(order()).toBe(1);
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(200);
  });
  it("a CALLER on this show may call (Next, Hold, alert) with the lease, but may not Start, Skip, Cut, Jump or select a show", async () => {
    users["u-a"] = { role: "viewer" };
    grants["u-a"] = [callerOnShow];
    as("u-a");
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(200);
    expect((await json(await send({ action: "togglePause", clientId: A }))).status).toBe(200);
    expect((await json(await send({ action: "setAlert", alert: { message: "Stand by", severity: "info" } }))).status).toBe(200);
    for (const body of [{ action: "start", clientId: A }, { action: "skipCue", clientId: A, reason: "Because" }, { action: "cutCue", clientId: A, reason: "Because" }, { action: "jumpTo", order: 4, maxOrder: 5, clientId: A }, { action: "selectSession", sessionId: "session-a", clientId: A }]) {
      expect(await json(await send(body)), body.action).toMatchObject({ status: 403, capability: "live.control" });
    }
    expect(order()).toBe(2);
  });
  it("a CONTROLLER on this show may Skip and Jump; the same grant on a DIFFERENT show gives nothing here", async () => {
    grants["u-a"] = [controllerOnShow];
    as("u-a");
    expect((await json(await send({ action: "skipCue", clientId: A, reason: "Because" }))).status).toBe(200);
    grants["u-a"] = [{ role: "controller", scope: { kind: "show", id: "another-show" } }];
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(403);
    expect(order()).toBe(3);
  });
  it("an observer-scoped member can watch but every command is refused", async () => {
    grants["u-a"] = [{ role: "observer", scope: { kind: "show", id: "session-a" } }];
    as("u-a");
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(403);
    expect((await json(await send({ action: "claimControl", clientId: A }))).status).toBe(403);
  });
  it("an unknown action is held to the strictest requirement and is refused", async () => {
    grants["u-a"] = [callerOnShow];
    as("u-a");
    expect((await json(await send({ action: "launchRockets", clientId: A }))).status).toBe(403);
  });
});

describe("two controllers, second tabs, takeover and revocation (KF-258)", () => {
  beforeEach(() => {
    grants["u-a"] = [controllerOnShow];
    grants["u-b"] = [controllerOnShow];
  });
  it("a second TAB of the same user is a different client: it cannot command until it takes the lease, and the first tab then stops", async () => {
    as("u-a");
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A2 }))).status).toBe(423);
    const taken = await json(await send({ action: "claimControl", clientId: A2, force: true, reason: "Moving to my other screen" }));
    expect(taken.status).toBe(200);
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(423); // the old tab is fenced
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A2 }))).status).toBe(200);
    expect(order()).toBe(2);
  });
  it("two controllers press at the same moment: exactly ONE command applies, the other is told and nothing is doubled", async () => {
    as("u-a");
    // B takes over first, then both race: only the current holder's command can apply
    await send({ action: "claimControl", clientId: A, force: false });
    const [x, y] = await Promise.all([
      (as("u-a"), send({ action: "next", maxOrder: 5, clientId: A }).then(json)),
      (as("u-b"), send({ action: "next", maxOrder: 5, clientId: B }).then(json)),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 423]);
    expect(order()).toBe(2);
  });
  it("takeover needs a reason; after it the previous holder's DELAYED command is refused and the show moves once", async () => {
    as("u-b");
    expect((await json(await send({ action: "claimControl", clientId: B, force: true }))).code).toBe("reason_required");
    expect((await json(await send({ action: "claimControl", clientId: B, force: true, reason: "Caller is unwell" }))).status).toBe(200);
    as("u-a"); // the old holder's request finally arrives
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(423);
    expect(order()).toBe(1);
    expect(db.activity.some((a) => a.action === "claimControl" && /Caller is unwell/.test(a.detail ?? ""))).toBe(true);
  });
  it("a request held between its read and its write loses to a takeover that lands first: no double advance, a clear conflict", async () => {
    as("u-a");
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let first = true;
    db.gate = async () => {
      if (first) {
        first = false;
        await held;
      }
    };
    const slow = send({ action: "next", maxOrder: 5, clientId: A }).then(json);
    await new Promise((r) => setTimeout(r, 5));
    as("u-b");
    expect((await json(await send({ action: "claimControl", clientId: B, force: true, reason: "Taking over now" }))).status).toBe(200);
    release();
    const r = await slow;
    expect([409, 423]).toContain(r.status);
    expect(order()).toBe(1);
  });
  it("a REVOKED user is refused outright (nothing written); a revoked HOLDER leaves the lease until it is taken or lapses, and the next controller can take it with a reason", async () => {
    users["u-a"] = "revoked";
    as("u-a");
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: A }))).status).toBe(404);
    expect(order()).toBe(1);
    as("u-b");
    expect((await json(await send({ action: "claimControl", clientId: B }))).status).toBe(423); // A's lease is still fresh
    expect((await json(await send({ action: "claimControl", clientId: B, force: true, reason: "Previous caller left the event" }))).status).toBe(200);
    expect((await json(await send({ action: "next", maxOrder: 5, clientId: B }))).status).toBe(200);
  });
  it("an abandoned lease (no heartbeat for over 45 s) is claimed without a takeover reason", async () => {
    db.live = { ...db.live, controller_claimed_at: new Date(Date.now() - 60_000).toISOString() };
    as("u-b");
    expect((await json(await send({ action: "claimControl", clientId: B }))).status).toBe(200);
  });
  it("duplicate delivery of the same SKIP (a double tap, a retry): the show moves past ONE cue", async () => {
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    try {
      as("u-a");
      const body = { action: "skipCue", clientId: A, reason: "Running late", commandId: "00000000-0000-4000-8000-000000000077" };
      const [x, y] = await Promise.all([send(body).then(json), send(body).then(json)]);
      expect(order()).toBe(3);
      expect([x, y].filter((r) => r.status === 200 && !r.replayed)).toHaveLength(1);
    } finally {
      delete process.env.LIVE_COMMAND_RECEIPTS;
    }
  });
});
