import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// Isolated simulated clients against ONE in-memory live_state (lib/server/live-fake-db.ts), to exercise the lease,
// the expected-state guard, command identity and receipts under real interleavings. The fake models the prepared
// SQL function; it is NOT proof about a database. Nothing here touches a real service.
vi.mock("server-only", () => ({}));

import { makeFakeLive, tick } from "./live-fake-db";

const fake = makeFakeLive();
const db = fake.db;
const logged: { action: string; detail: string }[] = [];
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({
  logActivity: async (_s: unknown, eventId: string, action: string, detail: string) => void (logged.push({ action, detail }), db.activity.push({ event_id: eventId, action, detail, actor_name: "Integration", created_at: new Date().toISOString() })),
  logActivityAs: async (_s: unknown, eventId: string, userId: string, action: string, detail: string) => void (logged.push({ action, detail }), db.activity.push({ event_id: eventId, action, detail, actor_name: `name-of-${userId}`, created_at: new Date().toISOString() })),
}));

const { runLiveAction } = await import("@/lib/server/live-action");
const A = "op-aaaa1111", B = "op-bbbb2222";
const UA = { eventId: "event-a", userId: "user-a" };
const UB = { eventId: "event-a", userId: "user-b" };
const cmd = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const send = (actor: { eventId: string; userId: string | null; actorName?: string }, body: Record<string, unknown>) => runLiveAction(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }), actor);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;
const fresh = (ageMs = 1000) => new Date(Date.now() - ageMs).toISOString();

beforeEach(() => {
  logged.length = 0;
  fake.reset(A);
  process.env.LIVE_COMMAND_RECEIPTS = "on";
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});

describe("command identity and receipts (the gated path)", () => {
  it("two simultaneous copies of one Next advance the show ONCE; the other is a replay", async () => {
    const body = { action: "next", maxOrder: 5, clientId: A, commandId: cmd(1), expected: { sessionId: "session-a", order: 1 } };
    const [x, y] = await Promise.all([send(UA, body).then(json), send(UA, body).then(json)]);
    expect(order()).toBe(2);
    expect(db.live.version).toBe(11);
    expect(db.receipts.size).toBe(1);
    // one applied; the other either replayed (read the receipt) or lost the version race and was told so; never a second advance
    const outcomes = [x, y].map((r) => (r.replayed ? "replayed" : r.status === 200 ? "applied" : r.code));
    expect(outcomes.filter((o) => o === "applied")).toHaveLength(1);
    expect(outcomes.filter((o) => o !== "applied").every((o) => o === "replayed" || o === "version_conflict" || o === "state_changed")).toBe(true);
  });

  it("a repeat after the answer was lost is recognised as the same command and changes nothing", async () => {
    const body = { action: "next", maxOrder: 5, clientId: A, commandId: cmd(2) };
    expect((await json(await send(UA, body))).receipt).toMatchObject({ idempotent: true, commandId: cmd(2) });
    expect(order()).toBe(2);
    const again = await json(await send(UA, body)); // the client never saw the first answer
    expect(again).toMatchObject({ ok: true, replayed: true, receipt: { idempotent: true } });
    expect(order()).toBe(2);
    expect(db.live.version).toBe(11);
    expect(logged.filter((l) => l.action === "next")).toHaveLength(1); // audited once
  });

  it("a replay is recognised even though the show has moved on (it is not refused as 'state changed')", async () => {
    const body = { action: "next", maxOrder: 5, clientId: A, commandId: cmd(3), expected: { sessionId: "session-a", order: 1 } };
    await send(UA, body);
    await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(4) }); // order is now 3
    const again = await json(await send(UA, body));
    expect(again).toMatchObject({ ok: true, replayed: true });
    expect(order()).toBe(3);
  });

  it("the same id reused for a different command, actor or device is refused, never treated as success", async () => {
    await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(5) });
    const v = db.live.version;
    for (const [who, body] of [
      [UA, { action: "previous", minOrder: 1, clientId: A, commandId: cmd(5) }], // other action
      [UA, { action: "next", maxOrder: 4, clientId: A, commandId: cmd(5) }], // other payload
      [UB, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(5) }], // other actor
      [UA, { action: "next", maxOrder: 5, clientId: B, commandId: cmd(5) }], // other device
    ] as const) {
      const r = await json(await send(who, body));
      expect(r, JSON.stringify(body)).toMatchObject({ status: 409, ok: false, code: "command_id_reused" });
    }
    expect(db.live.version).toBe(v);
    expect(order()).toBe(2);
  });

  it("a command that lost the version race leaves no receipt and can be sent again with the same id", async () => {
    db.gate = async () => {
      db.gate = null;
      db.live = { ...db.live, version: 11 }; // another writer got in between this request's read and its write
    };
    const lost = await json(await send(UA, { action: "togglePause", clientId: A, commandId: cmd(6) }));
    expect(lost).toMatchObject({ status: 409, code: "version_conflict" });
    expect(db.receipts.size).toBe(0);
    const retry = await json(await send(UA, { action: "togglePause", clientId: A, commandId: cmd(6) }));
    expect(retry).toMatchObject({ status: 200, ok: true });
    expect(db.receipts.size).toBe(1);
  });

  it("when the database function is not installed the write still works and the answer says it is NOT idempotent", async () => {
    db.rpcMissing = true;
    const r = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(7) }));
    expect(r).toMatchObject({ status: 200, ok: true, receipt: { idempotent: false, note: "receipts_unavailable" } });
    expect(order()).toBe(2);
  });

  it("without the switch nothing is claimed: the answer says non-idempotent", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    const r = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(8) }));
    expect(r).toMatchObject({ status: 200, receipt: { idempotent: false, commandId: cmd(8) } });
    expect(db.receipts.size).toBe(0);
  });

  it("a malformed command id is a 400 and writes nothing", async () => {
    const r = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: "not-a-uuid" }));
    expect(r).toMatchObject({ status: 400, code: "bad_command_id" });
    expect(order()).toBe(1);
  });
});

describe("what the operator saw (expected state)", () => {
  it("a press on a stale screen is refused and writes nothing; the answer carries the current state", async () => {
    db.live = { ...db.live, progress_by_session: { "session-a": { currentOrder: 3, startedAt: "2026-01-01T00:00:00.000Z" } } };
    const r = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, expected: { sessionId: "session-a", order: 2 } }));
    expect(r).toMatchObject({ status: 409, ok: false, code: "state_changed" });
    expect(r.state.progress_by_session["session-a"].currentOrder).toBe(3);
    expect(order()).toBe(3);
    expect(db.live.version).toBe(10);
  });
  it("a wrong session or a wrong Hold state is refused too; matching expectations go through", async () => {
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, expected: { sessionId: "other-session", order: 1 } }))).code).toBe("state_changed");
    expect((await json(await send(UA, { action: "togglePause", clientId: A, expected: { paused: true } }))).code).toBe("state_changed"); // screen said "on hold"; it is running
    expect((await json(await send(UA, { action: "togglePause", clientId: A, expected: { paused: false } }))).status).toBe(200);
  });
  it("after a lost answer the duplicate cannot advance twice when expected state is sent, even without receipts", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    const body = { action: "next", maxOrder: 5, clientId: A, expected: { sessionId: "session-a", order: 1 } };
    expect((await json(await send(UA, body))).status).toBe(200);
    const dup = await json(await send(UA, body));
    expect(dup).toMatchObject({ status: 409, code: "state_changed" });
    expect(order()).toBe(2);
  });
  it("old callers that send no expected state behave exactly as before (and a blind duplicate DOES advance twice, which is why the client sends it)", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    await send(UA, { action: "next", maxOrder: 5, clientId: A });
    await send(UA, { action: "next", maxOrder: 5, clientId: A });
    expect(order()).toBe(3);
  });
  it("a malformed expected is a 400", async () => {
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, expected: { order: "2" } }))).code).toBe("bad_expected");
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, expected: [1] }))).code).toBe("bad_expected");
  });
});

describe("the lease: acquire, renew, release, stale, takeover, fencing", () => {
  it("another client's sequencing command is refused while the lease is healthy, and a stale lease is claimable without force", async () => {
    expect((await json(await send(UB, { action: "next", maxOrder: 5, clientId: B }))).status).toBe(423);
    db.live = { ...db.live, controller_claimed_at: fresh(50_000) }; // 50 s: abandoned by the server's own rule
    const stale = await json(await send(UB, { action: "claimControl", clientId: B }));
    expect(stale).toMatchObject({ status: 200, ok: true });
    expect(db.live.controller_id).toBe(B);
    expect(logged.at(-1)!.detail).toBe("Took control [device op-bbbb2222]"); // not a takeover: nobody held it
  });
  it("a delayed renewal keeps the lease only while it is inside the window; after a takeover the old holder's renewal is a harmless no-op", async () => {
    db.live = { ...db.live, controller_claimed_at: fresh(44_000) };
    expect((await json(await send(UA, { action: "renewControl", clientId: A }))).status).toBe(200);
    expect(Date.now() - Date.parse(db.live.controller_claimed_at as string)).toBeLessThan(2000);
    await send(UB, { action: "claimControl", clientId: B, force: true, reason: "Tablet died" });
    const late = await json(await send(UA, { action: "renewControl", clientId: A }));
    expect(late).toMatchObject({ ok: true, noop: true });
    expect(db.live.controller_id).toBe(B); // the old holder's renewal did not take it back
  });
  it("taking a live lease needs a reason, recorded with who it was taken from; a plain claim of a held lease is 423", async () => {
    expect((await json(await send(UB, { action: "claimControl", clientId: B }))).status).toBe(423);
    for (const reason of [undefined, "", "  ", "no", "x".repeat(201)]) {
      expect((await json(await send(UB, { action: "claimControl", clientId: B, force: true, reason }))).code, String(reason)).toBe("reason_required");
    }
    expect(db.live.controller_id).toBe(A);
    const ok = await json(await send(UB, { action: "claimControl", clientId: B, force: true, reason: "  Operator   left the room " }));
    expect(ok.status).toBe(200);
    expect(logged.at(-1)).toEqual({ action: "claimControl", detail: "Took control by takeover, from device aaaa11, reason: Operator left the room [device op-bbbb2222]" });
  });
  it("fencing: once B has taken over, A's next command is refused and nothing of A's is applied", async () => {
    await send(UB, { action: "claimControl", clientId: B, force: true, reason: "Handover failed" });
    const v = db.live.version;
    const r = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(20), expected: { sessionId: "session-a", order: 1 } }));
    expect(r.status).toBe(423);
    expect(db.live.version).toBe(v);
    expect(order()).toBe(1);
  });
  it("takeover race, takeover first: A's in-flight Next (read before the takeover) loses the version race and is not applied", async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    db.gate = async () => {
      db.gate = null;
      await hold; // A has read the row and is paused before its write
    };
    const aNext = send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(21) }).then(json);
    await tick(); await tick();
    const takeover = await json(await send(UB, { action: "claimControl", clientId: B, force: true, reason: "Emergency" }));
    expect(takeover.status).toBe(200);
    release();
    const a = await aNext;
    expect(a.status).toBe(409); // version_conflict: A's write was based on the row before the takeover
    expect(order()).toBe(1);
    expect(db.live.controller_id).toBe(B);
    // and A retrying the same command id now meets the lease, not the old state
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(21) }))).status).toBe(423);
  });
  it("takeover race, command first: A's Next lands, and B's takeover then proceeds against the new version", async () => {
    const a = await json(await send(UA, { action: "next", maxOrder: 5, clientId: A, commandId: cmd(22) }));
    expect(a.status).toBe(200);
    const b = await json(await send(UB, { action: "claimControl", clientId: B, force: true, reason: "Emergency" }));
    expect(b.status).toBe(200);
    expect(order()).toBe(2);
    expect(db.live.controller_id).toBe(B);
  });
  it("reconnect: a device that comes back after being taken over can only observe, not command, until it claims again", async () => {
    await send(UB, { action: "claimControl", clientId: B, force: true, reason: "Planned swap" });
    expect((await json(await send(UA, { action: "togglePause", clientId: A }))).status).toBe(423);
    db.live = { ...db.live, controller_claimed_at: fresh(60_000) }; // B went quiet
    expect((await json(await send(UA, { action: "claimControl", clientId: A }))).status).toBe(200); // abandoned lease: plain claim
    expect((await json(await send(UA, { action: "togglePause", clientId: A }))).status).toBe(200);
  });
});

describe("request and hand-off", () => {
  it("a request is only advisory: it changes no state and is audited with the asking device", async () => {
    const v = db.live.version;
    const r = await json(await send(UB, { action: "requestControl", clientId: B, reason: "My turn to run the evening" }));
    expect(r).toMatchObject({ status: 200, requested: true });
    expect(db.live.version).toBe(v);
    expect(db.live.controller_id).toBe(A);
    expect(logged.at(-1)).toEqual({ action: "requestControl", detail: `Asked for control from device aaaa11: My turn to run the evening [device ${B}]` });
  });
  it("asking when nobody holds it, or when you hold it yourself, is a no-op that says so", async () => {
    expect(await json(await send(UA, { action: "requestControl", clientId: A }))).toMatchObject({ noop: true, reason: "you_hold_it" });
    db.live = { ...db.live, controller_id: null, controller_claimed_at: null };
    expect(await json(await send(UB, { action: "requestControl", clientId: B }))).toMatchObject({ noop: true, reason: "nobody_holds_it" });
  });
  it("the holder hands over to the device that asked: one write, the old holder is fenced in the same step, with a fresh lease for the new one", async () => {
    await send(UB, { action: "requestControl", clientId: B });
    const r = await json(await send(UA, { action: "handoffControl", clientId: A, toClientId: B }));
    expect(r.status).toBe(200);
    expect(db.live.controller_id).toBe(B);
    expect(Date.now() - Date.parse(db.live.controller_claimed_at as string)).toBeLessThan(2000);
    expect(logged.at(-1)!.detail).toContain(`[device ${A}] [to ${B}]`);
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: A }))).status).toBe(423);
  });
  it("a hand-off to a device that never asked, or by someone who does not hold the lease, is refused", async () => {
    expect(await json(await send(UA, { action: "handoffControl", clientId: A, toClientId: B }))).toMatchObject({ status: 409, code: "no_request" });
    await send(UB, { action: "requestControl", clientId: B });
    expect((await json(await send(UB, { action: "handoffControl", clientId: B, toClientId: B }))).status).toBe(423); // B does not hold it
    expect(db.live.controller_id).toBe(A);
    expect((await json(await send(UA, { action: "handoffControl", clientId: A, toClientId: "../etc" }))).code).toBe("bad_target");
  });
  it("a request older than five minutes cannot be handed to", async () => {
    await send(UB, { action: "requestControl", clientId: B });
    db.activity[0].created_at = new Date(Date.now() - 6 * 60_000).toISOString();
    expect((await json(await send(UA, { action: "handoffControl", clientId: A, toClientId: B }))).code).toBe("no_request");
  });
});

describe("the shared machine entry point", () => {
  it("a trusted adapter cannot reuse its authentication for another event by changing the body", async () => {
    const r = await runLiveAction(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "event-b", action: "next", maxOrder: 5, clientId: A }) }), UA);
    expect(r.status).toBe(404);
    expect(order()).toBe(1);
  });
  it("an adapter actor is bound by the same rules: identity includes the actor, and it needs the lease like anyone", async () => {
    const adapter = { eventId: "event-a", userId: null, actorName: "Companion" };
    expect((await json(await send(adapter, { action: "next", maxOrder: 5, clientId: "integration:cred-1", commandId: cmd(30) }))).status).toBe(423);
    db.live = { ...db.live, controller_id: "integration:cred-1", controller_claimed_at: fresh() };
    expect((await json(await send(adapter, { action: "next", maxOrder: 5, clientId: "integration:cred-1", commandId: cmd(30) }))).status).toBe(200);
    // the same id from a human actor is a different command
    expect((await json(await send(UA, { action: "next", maxOrder: 5, clientId: "integration:cred-1", commandId: cmd(30) }))).code).toBe("command_id_reused");
  });
});
