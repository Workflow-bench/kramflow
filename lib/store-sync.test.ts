import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// KF-255 / KF-256 through the real store module with a scripted realtime channel and a scripted live_state read.
type Handler = (p: { new: Record<string, unknown> }) => void;
let handler: Handler | null = null;
let statusCb: ((s: string) => void) | null = null;
let readQueue: (() => Promise<{ data: Record<string, unknown> | null; error: unknown }>)[] = [];
let reads = 0;
let signals: AbortSignal[] = [];
vi.mock("./supabase/client", () => ({
  realtimeReady: async () => {},
  supabaseBrowser: () => ({
    channel: () => ({
      on(_t: string, _f: unknown, cb: Handler) {
        handler = cb;
        return this;
      },
      subscribe(cb: (s: string) => void) {
        statusCb = cb;
        return this;
      },
    }),
    from: () => ({
      select: () => ({
        eq: () => ({
          abortSignal(sig: AbortSignal) {
            signals.push(sig);
            return this;
          },
          single: () => {
            reads++;
            const next = readQueue.shift();
            return next ? next() : Promise.resolve({ data: null, error: new Error("no script") });
          },
        }),
      }),
    }),
  }),
}));
vi.mock("./client-id", () => ({ getClientId: () => "op-test0001" }));
vi.mock("./event-context", () => ({ useEventId: () => "e1" }));
const { __storeTesting } = await import("./store");

const row = (version: number, order: number) => ({ version, active_session_id: "s1", paused_at: null, alert: null, progress_by_session: { s1: { currentOrder: order, startedAt: null } }, notes_overrides: {}, controller_id: null, controller_claimed_at: null, item_actuals: {} });
const ok = (r: Record<string, unknown>) => () => Promise.resolve({ data: r, error: null });
const tick = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
async function fresh() {
  const inst = __storeTesting.getInstance(`e-${++n}`);
  handler = null;
  statusCb = null;
  readQueue = [];
  reads = 0;
  signals = [];
  await __storeTesting.openLiveStateChannel(inst);
  return inst;
}
const order = (inst: { cachedState: { progressBySession: Record<string, { currentOrder: number | null }> } }) => inst.cachedState.progressBySession.s1?.currentOrder;

describe("realtime ordering and gaps", () => {
  beforeEach(() => void 0);
  it("a push that is exactly the next version is applied without a re-read", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    handler!({ new: row(11, 2) });
    expect(order(inst)).toBe(2);
    expect(reads).toBe(1);
    expect(inst.catchingUp).toBe(false);
  });
  it("a push that SKIPS a version is not shown as current: the screen re-reads, says it is catching up, and then shows the truth", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    let release!: () => void;
    readQueue.push(() => new Promise((r) => (release = () => r({ data: row(13, 4), error: null }))));
    handler!({ new: row(13, 4) }); // versions 11 and 12 were missed
    expect(order(inst)).toBe(1); // still the last good state, not the pushed row
    expect(inst.catchingUp).toBe(true);
    release();
    await tick();
    await tick();
    expect(order(inst)).toBe(4);
    expect(inst.catchingUp).toBe(false);
    expect(inst.lastVersion).toBe(13);
  });
  it("a late older push is ignored; an unversioned push is not trusted and triggers a re-read", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 3)));
    await __storeTesting.hydrate(inst);
    handler!({ new: row(9, 2) });
    expect(order(inst)).toBe(3);
    readQueue.push(ok(row(10, 3)));
    handler!({ new: { ...row(11, 9), version: undefined } });
    await tick();
    expect(reads).toBe(2);
    expect(order(inst)).toBe(3);
  });
  it("reconnecting re-reads before the screen counts itself current", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    statusCb!("SUBSCRIBED"); // first connect: no catch-up needed
    await __storeTesting.hydrate(inst);
    readQueue.push(ok(row(14, 5)));
    statusCb!("CHANNEL_ERROR");
    statusCb!("SUBSCRIBED");
    expect(inst.catchingUp).toBe(true);
    await tick();
    await tick();
    expect(order(inst)).toBe(5);
    expect(inst.catchingUp).toBe(false);
  });
  it("a failed refresh keeps the last state on screen and says the refresh failed; a later success clears it", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 2)));
    await __storeTesting.hydrate(inst);
    readQueue.push(() => Promise.resolve({ data: null, error: new Error("boom") }));
    await __storeTesting.hydrate(inst);
    expect(order(inst)).toBe(2); // not blanked
    expect(inst.refreshError).toMatch(/Showing the last state/);
    readQueue.push(ok(row(11, 3)));
    await __storeTesting.hydrate(inst);
    expect(inst.refreshError).toBeNull();
    expect(order(inst)).toBe(3);
  });
});

// ---- Batch 2 R1 F2: catching up ends only when a row that MEETS the requirement has been APPLIED -------------------------------------
import { degradedState } from "./degraded-policy";
const allowed = (inst: { connectionStatus: "connected" | "reconnecting" | "disconnected"; catchingUp: boolean }) =>
  degradedState({ connection: inst.connectionStatus, liveKnown: true, catchingUp: inst.catchingUp, authorityUnknown: false, unresolvedCommands: 0 }).commandsAllowed;
const deferred = () => {
  let resolve!: (v: { data: Record<string, unknown> | null; error: unknown }) => void;
  const p = new Promise<{ data: Record<string, unknown> | null; error: unknown }>((r) => (resolve = r));
  return { p, resolve };
};
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

describe("recovery watermark (F2)", () => {
  it("a read OLDER than the gap leaves the screen catching up, commands stopped by the STORE, last good data shown; the eventual fresh read clears it", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    readQueue.push(ok(row(12, 3))); // the read after the gap push is older than the pushed v13
    handler!({ new: row(13, 4) });
    await settle();
    expect(inst.lastVersion).toBe(12); // a newer read than v10 IS applied (monotonic), but it is not enough
    expect(order(inst)).toBe(3);
    expect(inst.catchingUp).toBe(true);
    expect(inst.refreshError).toMatch(/still catching up/);
    expect(allowed(inst)).toBe(false);
    // the store itself refuses a command, sends nothing, saves nothing
    const sent = await __storeTesting.sendAction(inst.eventId, { action: "next", maxOrder: 5, clientId: "op-test0001" });
    expect(sent).toBe(false);
    expect(inst.localRefusal).toMatchObject({ code: "degraded" });
    expect(reads).toBe(2);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(inst.eventId);
    await settle();
    expect(order(inst)).toBe(4);
    expect(inst.catchingUp).toBe(false);
    expect(inst.refreshError).toBeNull();
    expect(allowed(inst)).toBe(true);
  });
  it("a FAILED read leaves it catching up with the error said and commands stopped; Retry succeeds later", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    readQueue.push(() => Promise.resolve({ data: null, error: new Error("offline read") }));
    handler!({ new: row(13, 4) });
    await settle();
    expect(inst.catchingUp).toBe(true);
    expect(inst.refreshError).toMatch(/Showing the last state/);
    expect(order(inst)).toBe(1); // last good, not blanked, not the pushed row
    expect(allowed(inst)).toBe(false);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(inst.eventId);
    await settle();
    expect(inst.catchingUp).toBe(false);
    expect(order(inst)).toBe(4);
  });
  it("a MISSING row (no data, no error) is a failure too", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    readQueue.push(() => Promise.resolve({ data: null, error: null }));
    handler!({ new: row(13, 4) });
    await settle();
    expect(inst.catchingUp).toBe(true);
    expect(allowed(inst)).toBe(false);
  });
  it("a read still IN FLIGHT clears nothing: commands stay stopped until it is applied", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    const d = deferred();
    readQueue.push(() => d.p);
    handler!({ new: row(13, 4) });
    await settle();
    expect(inst.catchingUp).toBe(true);
    expect(allowed(inst)).toBe(false);
    d.resolve({ data: row(13, 4), error: null });
    await settle();
    expect(inst.catchingUp).toBe(false);
  });
  it("TWO gaps while one read is pending: the first read (v13) is applied but is not enough for v16; a second read is made and only it clears", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    const first = deferred();
    readQueue.push(() => first.p);
    handler!({ new: row(13, 4) });
    handler!({ new: row(16, 7) }); // arrives while the first read is still running: must be remembered, not dropped
    expect(reads).toBe(2); // 1 initial + 1 in flight; the second request is queued behind it
    readQueue.push(ok(row(16, 7)));
    first.resolve({ data: row(13, 4), error: null });
    await settle();
    expect(reads).toBe(3); // exactly one follow-up read
    expect(order(inst)).toBe(7);
    expect(inst.lastVersion).toBe(16);
    expect(inst.catchingUp).toBe(false);
  });
  it("a RECONNECT while a read is running: that read started before the reconnect, so it does not count; the follow-up read does", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    statusCb!("SUBSCRIBED");
    await __storeTesting.hydrate(inst);
    const running = deferred();
    readQueue.push(() => running.p);
    handler!({ new: row(12, 3) }); // gap: a read starts
    statusCb!("CHANNEL_ERROR");
    statusCb!("SUBSCRIBED"); // reconnect while that read is still running
    expect(inst.catchingUp).toBe(true);
    readQueue.push(ok(row(12, 3)));
    running.resolve({ data: row(12, 3), error: null }); // satisfies the VERSION (12) but started before the reconnect
    await settle();
    expect(reads).toBe(3);
    expect(inst.catchingUp).toBe(false); // cleared only after the second read, which started after the reconnect
    expect(inst.need).toBeNull();
  });
  it("a RECONNECT is not satisfied by an old read alone: with a read already in flight and nothing newer, it stays catching up until a later read lands", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    statusCb!("SUBSCRIBED");
    await __storeTesting.hydrate(inst);
    const running = deferred();
    readQueue.push(() => running.p);
    void __storeTesting.hydrate(inst); // an ordinary refresh is running
    statusCb!("CHANNEL_ERROR");
    statusCb!("SUBSCRIBED");
    const afterReconnect = deferred();
    readQueue.push(() => afterReconnect.p);
    running.resolve({ data: row(10, 1), error: null });
    await settle();
    expect(inst.catchingUp).toBe(true); // the first read began before the reconnect: not enough
    expect(allowed(inst)).toBe(false);
    afterReconnect.resolve({ data: row(10, 1), error: null });
    await settle();
    expect(inst.catchingUp).toBe(false);
  });
  it("a gap push does NOT advance what the screen counts as seen: a read below it is still applied (monotonic), never rejected as 'older'", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    readQueue.push(ok(row(11, 2)));
    handler!({ new: row(14, 5) });
    await settle();
    expect(order(inst)).toBe(2);
    expect(inst.lastVersion).toBe(11);
  });
  it("a command ANSWER that reaches the required version ends a versioned recovery; it cannot end a 'fresh read' recovery", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    const d = deferred();
    readQueue.push(() => d.p);
    handler!({ new: row(13, 4) });
    expect(inst.catchingUp).toBe(true);
    // the command client applies a server-confirmed row (what an accepted command's answer does)
    (inst.commands as unknown as { apply: (r: Record<string, unknown>) => void }).apply(row(14, 5));
    expect(inst.lastVersion).toBe(14);
    expect(inst.catchingUp).toBe(false);
    d.resolve({ data: row(13, 4), error: null });
    await settle();
    expect(order(inst)).toBe(5); // the older late read never rolled it back
    // an unversioned push needs a fresh read, which a command answer cannot supply
    const d2 = deferred();
    readQueue.push(() => d2.p);
    handler!({ new: { ...row(15, 6), version: undefined } });
    expect(inst.catchingUp).toBe(true);
    (inst.commands as unknown as { apply: (r: Record<string, unknown>) => void }).apply(row(15, 6));
    expect(inst.catchingUp).toBe(true);
    d2.resolve({ data: row(15, 6), error: null });
    await settle();
    expect(inst.catchingUp).toBe(false);
  });
  it("a hung read keeps commands stopped for as long as it hangs; nothing is replayed when it eventually ends", async () => {
    const inst = await fresh();
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    readQueue.push(() => new Promise(() => {}));
    handler!({ new: row(13, 4) });
    await settle();
    expect(allowed(inst)).toBe(false);
    expect(await __storeTesting.sendAction(inst.eventId, { action: "next", maxOrder: 5, clientId: "op-test0001" })).toBe(false);
    expect(reads).toBe(2); // the refused command did not cause any request
  });
});


// ---- Batch 2 R2 F2: a read that never answers cannot hold recovery forever -------------------------------------------------------------
// Fake timers: the read deadline (8 s), the earliest a retry may replace a running read (1.5 s) and the backoff are all time-driven.
describe("a hung live-state read (R2-F2)", () => {
  const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const send = (inst: { eventId: string }) => __storeTesting.sendAction(inst.eventId, { action: "next", maxOrder: 5, clientId: "op-test0001" });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {}); // the store schedules automatic retries only in a browser
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  async function hungAtGap() {
    const inst = await fresh();
    statusCb!("SUBSCRIBED"); // first connection
    readQueue.push(ok(row(10, 1)));
    await __storeTesting.hydrate(inst);
    const old = deferred();
    readQueue.push(() => old.p); // the transport swallows this one: no answer, ever, until the test says so
    handler!({ new: row(13, 4) });
    await go(0);
    expect(inst.catchingUp).toBe(true);
    expect(inst.hydrating).toBe(true);
    return { inst, old };
  }

  it("Retry REPLACES a hung read without anyone answering it: the successor's fresh read is applied and releases the hold", async () => {
    const { inst, old } = await hungAtGap();
    await go(2000); // the hung read has been running long enough to be replaced
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(reads).toBe(3);
    expect(order(inst)).toBe(4);
    expect(inst.catchingUp).toBe(false);
    expect(inst.need).toBeNull();
    expect(inst.hydrating).toBe(false);
    expect(allowed(inst)).toBe(true);
    expect(signals[1].aborted).toBe(true); // a transport that honours cancellation is told
    void old; // never resolved
  });

  it("pressing Retry repeatedly does NOT start a storm: the first press replaces the hung read, further presses within the moment add nothing", async () => {
    const { inst } = await hungAtGap();
    readQueue.push(ok(row(13, 4)));
    for (let i = 0; i < 6; i++) __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(reads).toBe(3); // exactly one replacement
    expect(inst.catchingUp).toBe(false);
    for (let i = 0; i < 6; i++) __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(reads).toBe(3 + 1); // not hydrating any more: a later press is a plain single read (script exhausted, so it fails), never six
    expect(inst.catchingUp).toBe(false); // a failed extra read after recovery does not reopen it
  });

  it("with nobody pressing anything, the read gives up at its deadline, SAYS so, keeps commands stopped, and the automatic retry recovers", async () => {
    const { inst } = await hungAtGap();
    await go(7900);
    expect(inst.hydrating).toBe(true);
    await go(200); // past the 8 s deadline
    expect(inst.hydrating).toBe(false);
    expect(inst.catchingUp).toBe(true);
    expect(inst.refreshError).toMatch(/didn't answer in time/);
    expect(order(inst)).toBe(1); // last good data still shown
    expect(allowed(inst)).toBe(false);
    expect(await send(inst)).toBe(false);
    readQueue.push(ok(row(13, 4)));
    await go(1100); // first backoff step
    expect(reads).toBe(3);
    expect(order(inst)).toBe(4);
    expect(inst.catchingUp).toBe(false);
    expect(allowed(inst)).toBe(true);
  });

  it("the OLD read answering late, after its successor succeeded, is ignored: no rollback, no false 'current' from it", async () => {
    const { inst, old } = await hungAtGap();
    await go(2000);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(order(inst)).toBe(4);
    old.resolve({ data: row(11, 2), error: null }); // an older answer, finally
    await go(0);
    expect(order(inst)).toBe(4);
    expect(inst.lastVersion).toBe(13);
    expect(inst.catchingUp).toBe(false);
  });

  it("the OLD read answering late with a NEWER row is also ignored (the next push carries it); and its failure cannot reopen a recovered screen", async () => {
    const a = await hungAtGap();
    await go(2000);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(a.inst.eventId);
    await go(0);
    a.old.resolve({ data: row(14, 5), error: null });
    await go(0);
    expect(a.inst.lastVersion).toBe(13);
    const b = await hungAtGap();
    await go(2000);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(b.inst.eventId);
    await go(0);
    b.old.resolve({ data: null, error: new Error("late failure") });
    await go(0);
    expect(b.inst.refreshError).toBeNull();
    expect(b.inst.catchingUp).toBe(false);
  });

  it("an old read that is still pending when the OLD one is replaced twice never gets to clear anything either", async () => {
    const { inst } = await hungAtGap();
    await go(2000);
    const second = deferred();
    readQueue.push(() => second.p);
    __storeTesting.retryRecovery(inst.eventId); // replaces the first hung read with a second that also hangs
    await go(2000);
    readQueue.push(ok(row(13, 4)));
    __storeTesting.retryRecovery(inst.eventId); // replaces the second
    await go(0);
    expect(reads).toBe(4);
    expect(inst.catchingUp).toBe(false);
    second.resolve({ data: row(12, 3), error: null });
    await go(0);
    expect(order(inst)).toBe(4);
  });

  it("the SUCCESSOR fails: still catching up, commands still stopped, the failure is said, and a later attempt recovers", async () => {
    const { inst } = await hungAtGap();
    await go(2000);
    readQueue.push(() => Promise.resolve({ data: null, error: new Error("still down") }));
    __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(inst.catchingUp).toBe(true);
    expect(inst.refreshError).toMatch(/Couldn't refresh/);
    expect(allowed(inst)).toBe(false);
    expect(order(inst)).toBe(1);
    readQueue.push(ok(row(13, 4)));
    await go(1100);
    expect(inst.catchingUp).toBe(false);
    expect(order(inst)).toBe(4);
  });

  it("an OLDER row from the successor does not release the hold either (watermark), and the next attempt does", async () => {
    const { inst } = await hungAtGap();
    await go(2000);
    readQueue.push(ok(row(11, 2)));
    __storeTesting.retryRecovery(inst.eventId);
    await go(0);
    expect(inst.catchingUp).toBe(true);
    expect(allowed(inst)).toBe(false);
    readQueue.push(ok(row(13, 4)));
    await go(1100);
    expect(inst.catchingUp).toBe(false);
  });

  it("a RECONNECT while a read has hung replaces it: the post-reconnect read is what releases the hold", async () => {
    const { inst } = await hungAtGap();
    await go(3000);
    readQueue.push(ok(row(13, 4)));
    statusCb!("CHANNEL_ERROR");
    statusCb!("SUBSCRIBED");
    await go(0);
    expect(reads).toBe(3);
    expect(inst.catchingUp).toBe(false);
    expect(order(inst)).toBe(4);
  });

  it("a RECONNECT right after a read started only coalesces (a flapping connection cannot cause a read per flap)", async () => {
    const { inst } = await hungAtGap();
    for (let i = 0; i < 5; i++) {
      statusCb!("CHANNEL_ERROR");
      statusCb!("SUBSCRIBED");
    }
    await go(100);
    expect(reads).toBe(2);
    expect(inst.catchingUp).toBe(true);
  });

  it("a transport that IGNORES cancellation is still safe: the abandoned read's late answer changes nothing", async () => {
    const { inst, old } = await hungAtGap();
    await go(8100); // deadline: abandoned (signal aborted but the promise stays pending)
    expect(signals[1].aborted).toBe(true);
    readQueue.push(ok(row(13, 4)));
    await go(1100);
    expect(inst.catchingUp).toBe(false);
    old.resolve({ data: row(10, 1), error: null });
    await go(0);
    expect(order(inst)).toBe(4);
    expect(inst.lastVersion).toBe(13);
  });
});
