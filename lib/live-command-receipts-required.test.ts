import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// R1 / F2. A command that may be sent again is sent with `requireReceipt`: the SERVER applies it only atomically
// with its receipt, or refuses without writing anything. Receipt support is changed between the capability
// observation, the first send and the resend, and the assertions are on what was WRITTEN (live row version and
// state, audit rows, receipts), not only on response flags. In-memory MODEL of the prepared SQL function; no
// database, nothing here shows the migration was applied or run.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "./server/live-fake-db";
const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({
  logActivity: async () => {},
  logActivityAs: async (_s: unknown, eventId: string, userId: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: userId, created_at: new Date().toISOString() }),
}));
const { runLiveAction } = await import("./server/live-action");
const { LiveCommandClient } = await import("./live-command-client");

const A = "op-aaaa1111";
const U = { eventId: "event-a", userId: "user-a" };
const cmd = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const route = async (body: Record<string, unknown>) => {
  const res = await runLiveAction(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }), U);
  return { status: res.status, ...((await res.json()) as Record<string, unknown>) } as Record<string, unknown> & { status: number };
};
const startedAt = () => (db.live.progress_by_session as Record<string, { startedAt: string }>)["session-a"].startedAt;
const snapshot = () => JSON.stringify({ live: db.live, audit: db.activity.length, receipts: db.receipts.size });

beforeEach(() => {
  fake.reset(A);
  process.env.LIVE_COMMAND_RECEIPTS = "on";
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});
const timer = (n: number, extra: Record<string, unknown> = {}) => ({ action: "correctTimer", deltaSeconds: -30, clientId: A, commandId: cmd(n), ...extra });

describe("server: a receipt-required command is applied atomically with its receipt or refused without any write", () => {
  it("switch off: refused before anything is written (no live write, no audit row, no receipt)", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    const before = snapshot();
    const r = await route(timer(1, { requireReceipt: true }));
    expect(r).toMatchObject({ status: 409, ok: false, code: "receipts_required" });
    expect(snapshot()).toBe(before);
  });
  it("switch on but the database function is missing: refused, and NO ordinary write is made as a fallback", async () => {
    db.rpcMissing = true;
    const before = snapshot();
    expect(await route(timer(2, { requireReceipt: true }))).toMatchObject({ status: 409, code: "receipts_required" });
    expect(snapshot()).toBe(before);
  });
  it("switch on but the receipts table cannot be read: refused, nothing written", async () => {
    db.receiptsTableMissing = true;
    const before = snapshot();
    expect(await route(timer(3, { requireReceipt: true }))).toMatchObject({ status: 409, code: "receipts_required" });
    expect(snapshot()).toBe(before);
  });
  it("a command that requires a receipt but has no command id is a 400, nothing written", async () => {
    const before = snapshot();
    expect(await route({ action: "correctTimer", deltaSeconds: -30, clientId: A, requireReceipt: true })).toMatchObject({ status: 400, code: "bad_command_id" });
    expect(snapshot()).toBe(before);
  });
  it("supported: applied once with its receipt; a replay returns the stored fact and writes nothing", async () => {
    const first = await route(timer(4, { requireReceipt: true }));
    expect(first).toMatchObject({ status: 200, receipt: { idempotent: true } });
    const afterFirst = snapshot();
    expect(db.receipts.size).toBe(1);
    const again = await route(timer(4, { requireReceipt: true }));
    expect(again).toMatchObject({ status: 200, replayed: true });
    expect(snapshot()).toBe(afterFirst); // identical row, audit count and receipts: nothing was written
  });
  it("the flag is transport metadata: the same command with and without it has ONE identity (no spurious mismatch)", async () => {
    await route(timer(5)); // applied with a receipt (switch on)
    expect(await route(timer(5, { requireReceipt: true }))).toMatchObject({ status: 200, replayed: true });
    expect(await route(timer(5, { deltaSeconds: -45, requireReceipt: true }))).toMatchObject({ status: 409, code: "command_id_reused" }); // a different payload is still refused
  });
  it("two simultaneous copies of one receipt-required command apply it once", async () => {
    const [x, y] = await Promise.all([route(timer(6, { requireReceipt: true })), route(timer(6, { requireReceipt: true }))]);
    expect(db.receipts.size).toBe(1);
    expect(db.live.version).toBe(11);
    expect([x.status, y.status].sort()).toContain(200);
    expect([x, y].some((r) => r.replayed === true || r.status === 409)).toBe(true);
  });
  it("legacy first attempts keep their explicit non-idempotent contract (no flag, switch off)", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    expect(await route(timer(7))).toMatchObject({ status: 200, receipt: { idempotent: false, commandId: cmd(7) } });
    expect(db.receipts.size).toBe(0);
  });
});

describe("client + server: receipt support changing between observation, first send and resend", () => {
  function makeClient() {
    const wire: { body: Record<string, unknown>; status: number }[] = [];
    let loseNext = false;
    let dropNext = false;
    const client = new LiveCommandClient({
      eventId: "event-a",
      newId: (() => { let n = 100; return () => cmd(++n); })(),
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (x) => clearTimeout(x as never),
      applyRow: () => {},
      fetch: (async (url: string, init?: RequestInit) => {
        if (String(url).startsWith("/api/live/commands/")) return new Response(JSON.stringify({ ok: true, status: process.env.LIVE_COMMAND_RECEIPTS === "on" ? "not_recorded" : "unavailable" }));
        const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
        if (dropNext) { dropNext = false; throw new TypeError("never reached the server"); }
        const res = await runLiveAction(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), U);
        wire.push({ body, status: res.status });
        if (loseNext) { loseNext = false; throw new TypeError("answer lost"); }
        return res;
      }) as typeof fetch,
    });
    return { client, wire, loseNext: () => (loseNext = true), dropNext: () => (dropNext = true) };
  }

  it("Codex scenario: receipts observed, server goes legacy, first send REFUSED and its answer lost, resend refused: nothing written, and the original stays unknown", async () => {
    const c = makeClient();
    c.client.setReceiptsHint(true);
    delete process.env.LIVE_COMMAND_RECEIPTS;
    c.loseNext();
    const v0 = db.live.version;
    const startedBefore = startedAt();
    expect(await c.client.send({ action: "correctTimer", deltaSeconds: -30, clientId: A })).toBe(false);
    expect(c.wire[0].status).toBe(409); // refused before any write; only the ANSWER was lost
    expect(c.client.getAllUnresolved()).toHaveLength(1);
    const id = c.client.getUnresolved()!.commandId;
    expect(await c.client.sendAgain()).toBe(false);
    expect(c.client.getLastOutcome()).toMatchObject({ kind: "rejected", code: "receipts_required" });
    // the refusal of the RETRY does not settle the first attempt: same identity, same body, unknown, with the reason
    expect(c.client.getAllUnresolved()).toHaveLength(1);
    expect(c.client.getUnresolved()).toMatchObject({ commandId: id, idempotent: true, retryRefused: { code: "receipts_required" } });
    expect(db.live.version).toBe(v0);
    expect(startedAt()).toBe(startedBefore);
    expect(db.activity).toHaveLength(0);
    expect(db.receipts.size).toBe(0);
  });

  it("first send applied WITH its receipt and the answer lost; support disappears; resend refused and writes nothing; the original stays unknown; support returns: Check confirms it, resend is a replay with zero new writes", async () => {
    const c = makeClient();
    c.client.setReceiptsHint(true);
    c.loseNext();
    expect(await c.client.send({ action: "correctTimer", deltaSeconds: -30, clientId: A })).toBe(false);
    const id = c.client.getUnresolved()!.commandId;
    const body = c.client.getUnresolved()!.body;
    const applied = snapshot();
    const startedOnce = startedAt();
    expect(db.receipts.size).toBe(1);

    delete process.env.LIVE_COMMAND_RECEIPTS; // support disappears between first send and resend
    expect(await c.client.sendAgain()).toBe(false);
    expect(c.client.getLastOutcome()).toMatchObject({ kind: "rejected", code: "receipts_required" });
    expect(snapshot()).toBe(applied); // the refused resend wrote nothing
    expect(startedAt()).toBe(startedOnce);
    expect(c.client.getAllUnresolved()).toHaveLength(1); // still tracked: its result is NOT known to this client
    expect(c.client.getUnresolved()).toMatchObject({ commandId: id, body, retryRefused: { code: "receipts_required" } });

    process.env.LIVE_COMMAND_RECEIPTS = "on"; // support returns
    await c.client.check(id);
    expect(c.client.getUnresolved()!.looked!.text).toContain("has no record"); // fake lookup route answers not_recorded; see the replay below for the real fact
    expect(await c.client.sendAgain()).toBe(true); // same id, same frozen body
    expect(c.client.getLastOutcome()).toMatchObject({ kind: "accepted", replayed: true });
    expect(snapshot()).toBe(applied); // a receipt-confirmed replay: zero duplicate writes
    expect(c.client.getAllUnresolved()).toEqual([]); // only now is it settled
  });

  it("other unresolved commands are untouched by a refused resend, and a first attempt that NEVER arrived still recovers once support is back", async () => {
    const c = makeClient();
    c.client.setReceiptsHint(true);
    c.dropNext();
    await c.client.send({ action: "correctTimer", deltaSeconds: -30, clientId: A }); // never reached the server
    c.dropNext();
    await c.client.send({ action: "togglePause", clientId: A }); // another unknown
    const [first, second] = c.client.getAllUnresolved();
    delete process.env.LIVE_COMMAND_RECEIPTS;
    const before = snapshot();
    expect(await c.client.sendAgain(first.commandId)).toBe(false);
    expect(snapshot()).toBe(before); // nothing written
    const list = c.client.getAllUnresolved();
    expect(list.map((u) => u.commandId)).toEqual([first.commandId, second.commandId]);
    expect(list[0].retryRefused).toMatchObject({ code: "receipts_required" });
    expect(list[1].retryRefused).toBeNull();
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    expect(await c.client.sendAgain(first.commandId)).toBe(true);
    expect(db.receipts.size).toBe(1);
    expect(db.activity.filter((a) => a.action === "correctTimer")).toHaveLength(1);
    expect(c.client.getAllUnresolved().map((u) => u.commandId)).toEqual([second.commandId]);
  });

  it("first send never arrived with receipts on: the resend applies it exactly once (one live write, one audit row, one receipt)", async () => {
    const c = makeClient();
    c.client.setReceiptsHint(true);
    c.dropNext();
    const v0 = db.live.version as number;
    expect(await c.client.send({ action: "correctTimer", deltaSeconds: -30, clientId: A })).toBe(false);
    expect(db.live.version).toBe(v0);
    expect(await c.client.sendAgain()).toBe(true);
    expect(db.live.version).toBe(v0 + 1);
    expect(db.receipts.size).toBe(1);
    expect(db.activity.filter((a) => a.action === "correctTimer")).toHaveLength(1);
    expect(c.client.getAllUnresolved()).toEqual([]);
  });

  it("the capability observed after the first send does not retroactively make a legacy first attempt safe", async () => {
    const c = makeClient();
    c.client.setReceiptsHint(false); // nothing observed yet
    delete process.env.LIVE_COMMAND_RECEIPTS;
    c.loseNext();
    expect(await c.client.send({ action: "correctTimer", deltaSeconds: -30, clientId: A })).toBe(false);
    const u = c.client.getUnresolved()!;
    expect(u.idempotent).toBe(false); // legacy first attempt: it MAY have applied, once, without a receipt
    expect(db.receipts.size).toBe(0);
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    c.client.setReceiptsHint(true); // support appears later
    const v = db.live.version;
    expect(c.client.canSendAgain(u.commandId)).toBe(false); // still no send-again for THIS command
    expect(await c.client.sendAgain(u.commandId)).toBe(false);
    expect(db.live.version).toBe(v);
  });
});
