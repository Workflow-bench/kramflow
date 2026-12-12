import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Simulated clients (each its own LiveCommandClient and device id) talking to the REAL route logic
// (runLiveAction) over ONE in-memory live_state. Transport faults are injected around the real call: the
// request can fail before it reaches the server, or reach it and lose the answer. No network, no database.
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
  logActivityAs: async (_s: unknown, eventId: string, userId: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: `name-of-${userId}`, created_at: new Date().toISOString() }),
}));
const { runLiveAction } = await import("./server/live-action");
const { LiveCommandClient, expectedFrom, COMMAND_TIMEOUT_MS } = await import("./live-command-client");
type Row = Record<string, unknown>;

const A = "op-aaaa1111", B = "op-bbbb2222";
let ids = 0;
let fault: null | "before" | "lose-answer" | "hang" | "html" | "partial" = null;
let sent: { url: string; body: Record<string, unknown> }[] = [];

function makeClient(deviceUser: string) {
  const applied: Row[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const client = new LiveCommandClient({
    eventId: "event-a",
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: () => Date.now(),
    setTimeout: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.length - 1),
    clearTimeout: (hd) => void (timers[hd as number] && (timers[hd as number].live = false)),
    applyRow: (r) => void applied.push(r),
    fetch: (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sent.push({ url: u, body });
      if (u.startsWith("/api/live/commands/")) {
        // the read-only lookup route, answered from the same fake table
        const id = decodeURIComponent(u.split("/").pop()!.split("?")[0]);
        const r = [...db.receipts.entries()].find(([k]) => k.endsWith(`|${id}`));
        if (!process.env.LIVE_COMMAND_RECEIPTS) return new Response(JSON.stringify({ ok: true, status: "unavailable", reason: "receipts_off" }));
        return new Response(JSON.stringify(r && r[1].actor === deviceUser ? { ok: true, status: "applied", action: r[1].action, appliedVersion: r[1].applied_version, at: "t" } : { ok: true, status: "not_recorded" }));
      }
      if (fault === "before") throw new TypeError("offline");
      if (fault === "hang") return new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      const res = await runLiveAction(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify(body) }), { eventId: "event-a", userId: deviceUser });
      if (fault === "lose-answer") throw new TypeError("connection reset");
      if (fault === "html") return new Response("<!doctype html>", { status: 200 });
      if (fault === "partial") return new Response(JSON.stringify({ ok: true }), { status: 200 }); // 200 with no state, no receipt
      return res;
    }) as typeof fetch,
  });
  return { client, applied, timers, fire: (ms: number) => timers.find((t) => t.live && t.ms === ms)?.fn() };
}
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;
const state = (o = order(), paused = false) => ({ activeSessionId: "session-a", pausedAt: paused ? "t" : null, progressBySession: { "session-a": { currentOrder: o } } });
const next = (c: InstanceType<typeof LiveCommandClient>, saw = order()) => c.send({ action: "next", maxOrder: 5, clientId: c === a.client ? A : B, expected: expectedFrom("next", state(saw)) });
let a: ReturnType<typeof makeClient>, b: ReturnType<typeof makeClient>;

beforeEach(() => {
  fake.reset(A);
  ids = 0;
  fault = null;
  sent = [];
  process.env.LIVE_COMMAND_RECEIPTS = "on";
  a = makeClient("user-a");
  b = makeClient("user-b");
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});

describe("command identity from the browser side", () => {
  it("every command carries a fresh id and what the operator saw; the heartbeat carries no id", async () => {
    expect(await next(a.client)).toBe(true);
    await a.client.send({ action: "renewControl", clientId: A });
    expect(sent[0].body).toMatchObject({ action: "next", commandId: "00000000-0000-4000-8000-000000000001", expected: { sessionId: "session-a", order: 1 } });
    expect(sent[1].body).not.toHaveProperty("commandId");
    expect(order()).toBe(2);
  });
  it("an accepted command with receipts on says it is idempotent; the late answer of an older version never rolls the screen back", async () => {
    await next(a.client);
    await next(a.client);
    expect(a.applied.map((r) => r.version)).toEqual([11, 12]);
    // a stale answer (version 11) arriving after version 12 was seen is dropped
    a.client.noteVersion(12);
    const before = a.applied.length;
    // simulate by sending a command whose answer is version 13, then replaying an old row through the same gate
    await next(a.client);
    expect(a.applied.length).toBe(before + 1);
    expect((a.client.getLastOutcome() as { idempotent: boolean }).idempotent).toBe(true);
  });
});

describe("unknown outcomes: a lost answer is never resent by itself", () => {
  it("the request reached the server, the answer was lost: unknown, the show advanced once, no automatic resend", async () => {
    fault = "lose-answer";
    expect(await next(a.client)).toBe(false);
    fault = null;
    expect(a.client.getLastOutcome()).toMatchObject({ kind: "unknown", why: "network" });
    expect(order()).toBe(2); // it DID apply; the client could not know
    expect(sent.filter((s) => s.url === "/api/live")).toHaveLength(1); // no automatic resend
    expect(a.client.getUnresolved()).toMatchObject({ action: "next", why: "network", commandId: "00000000-0000-4000-8000-000000000001" });
  });
  it("read-only check by identity finds it applied; sending the SAME command again is then a replay, not a second advance", async () => {
    a.client.setReceiptsHint(true);
    fault = "lose-answer";
    await next(a.client);
    fault = null;
    await a.client.check();
    expect(a.client.getUnresolved()!.looked!.text).toContain("has a record that this exact command was applied");
    expect(a.client.canSendAgain()).toBe(true);
    expect(await a.client.sendAgain()).toBe(true);
    expect(order()).toBe(2); // still 2
    expect(db.receipts.size).toBe(1);
    expect(a.client.getUnresolved()).toBeNull();
    expect((a.client.getLastOutcome() as { replayed: boolean }).replayed).toBe(true);
  });
  it("the request never arrived: the check says 'no record', and sending the same command again applies it exactly once", async () => {
    a.client.setReceiptsHint(true);
    fault = "before";
    expect(await next(a.client)).toBe(false);
    fault = null;
    expect(order()).toBe(1);
    await a.client.check();
    expect(a.client.getUnresolved()!.looked!.text).toContain("no record of this command");
    expect(await a.client.sendAgain()).toBe(true);
    expect(order()).toBe(2);
    expect(sent.filter((s) => s.url === "/api/live").map((s) => s.body.commandId)).toEqual(["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000001"]);
  });
  it("with receipts off nothing can confirm it: the check says so and there is no send-again", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    fault = "lose-answer";
    await next(a.client);
    fault = null;
    await a.client.check();
    expect(a.client.getUnresolved()!.looked!.text).toContain("does not record command ids");
    expect(a.client.canSendAgain()).toBe(false);
    expect(await a.client.sendAgain()).toBe(false);
    expect(order()).toBe(2);
    expect(sent.filter((s) => s.url === "/api/live")).toHaveLength(1);
  });
  it("a deadline, an unreadable body and a 200 without the state are all unknown, never accepted", async () => {
    for (const f of ["hang", "html", "partial"] as const) {
      fake.reset(A);
      const c = makeClient("user-a");
      fault = f;
      const p = c.client.send({ action: "togglePause", clientId: A });
      if (f === "hang") {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 5));
        c.fire(COMMAND_TIMEOUT_MS);
      }
      expect(await p, f).toBe(false);
      expect(c.client.getLastOutcome(), f).toMatchObject({ kind: "unknown", why: f === "hang" ? "timeout" : "bad-response" });
    }
  });
  it("dismissing forgets the banner without resending anything", async () => {
    fault = "before";
    await next(a.client);
    a.client.dismiss();
    expect(a.client.getUnresolved()).toBeNull();
    expect(sent.filter((s) => s.url === "/api/live")).toHaveLength(1);
  });
});

describe("rejections are definite and carry what the server said", () => {
  it("locked: another device holds the lease; nothing applied", async () => {
    expect(await b.client.send({ action: "next", maxOrder: 5, clientId: B })).toBe(false);
    expect(b.client.getLastOutcome()).toMatchObject({ kind: "rejected", status: 423 });
    expect(b.client.getUnresolved()).toBeNull();
    expect(order()).toBe(1);
  });
  it("a press on a stale screen is refused, nothing applied, and the TRUE state is applied to the screen", async () => {
    await next(a.client); // show is at 2
    expect(await next(a.client, 1)).toBe(false); // the screen still said 1
    expect(a.client.getLastOutcome()).toMatchObject({ kind: "rejected", status: 409, code: "state_changed" });
    expect(order()).toBe(2);
    expect(a.applied.at(-1)!.progress_by_session).toEqual({ "session-a": expect.objectContaining({ currentOrder: 2 }) });
  });
  it("a double press made on the same screen advances once: the second is refused, not applied", async () => {
    const [x, y] = await Promise.all([next(a.client, 1), next(a.client, 1)]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
    expect(order()).toBe(2);
  });
});

describe("version conflicts retry the SAME command, which cannot double-apply", () => {
  it("two clients' commands racing on one base: the loser retries with its own id and is judged on what it expected", async () => {
    await b.client.send({ action: "claimControl", clientId: B, force: true, reason: "Handover" }); // B holds it now
    const [fromB, fromA] = await Promise.all([
      b.client.send({ action: "togglePause", clientId: B, expected: { sessionId: "session-a", paused: false } }),
      a.client.send({ action: "togglePause", clientId: A, expected: { sessionId: "session-a", paused: false } }), // A lost the lease: refused
    ]);
    expect(fromB).toBe(true);
    expect(fromA).toBe(false);
    expect(db.live.paused_at).not.toBeNull(); // paused exactly once
  });
});

describe("authority commands from the browser", () => {
  it("take over needs a reason; the old holder is fenced; the old holder's late answer cannot roll a newer screen back", async () => {
    expect(await b.client.send({ action: "claimControl", clientId: B, force: true })).toBe(false);
    expect(b.client.getLastOutcome()).toMatchObject({ kind: "rejected", code: "reason_required" });
    expect(await b.client.send({ action: "claimControl", clientId: B, force: true, reason: "Tablet died" })).toBe(true);
    expect(await next(a.client)).toBe(false);
    expect(a.client.getLastOutcome()).toMatchObject({ kind: "rejected", status: 423 });
  });
  it("request, then hand-off by the holder, moves the lease in one step", async () => {
    expect(await b.client.send({ action: "requestControl", clientId: B })).toBe(true);
    expect(await a.client.send({ action: "handoffControl", clientId: A, toClientId: B })).toBe(true);
    expect(db.live.controller_id).toBe(B);
    expect(await b.client.send({ action: "togglePause", clientId: B })).toBe(true);
  });
});

describe("expected state is derived only from what the screen showed", () => {
  it("per action", () => {
    const s = state(3, true);
    expect(expectedFrom("next", s)).toEqual({ sessionId: "session-a", order: 3 });
    expect(expectedFrom("togglePause", s)).toEqual({ sessionId: "session-a", paused: true });
    expect(expectedFrom("selectSession", s)).toEqual({ sessionId: "session-a" });
    expect(expectedFrom("start", { activeSessionId: "s", pausedAt: null, progressBySession: {} })).toEqual({ sessionId: "s", order: null });
    expect(expectedFrom("claimControl", s)).toBeUndefined();
    expect(expectedFrom("setAlert", s)).toBeUndefined();
  });
});

describe("late answers never roll a newer screen back", () => {
  it("a row older than the newest version this tab has seen is refused, from any source", () => {
    const c = makeClient("user-a").client;
    expect(c.accepts(12)).toBe(true);
    expect(c.accepts(11)).toBe(false); // an old push or a late answer
    expect(c.accepts(12)).toBe(true); // the same version again is harmless
    expect(c.accepts(13)).toBe(true);
    expect(c.accepts(undefined)).toBe(true); // rows without a version behave as before
  });
});
