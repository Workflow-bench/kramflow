import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// F1 (Remote acceptance correction): the browser's own "I am offline" is an immediate negative signal in the shared store; "online" is
// never a positive one. Real store module, scripted realtime channel and live_state read, scripted fetch. Fake timers drive the read
// deadline (8 s), the earliest a running read may be replaced (1.5 s) and the backoff.
let statusCb: ((s: string) => void) | null = null;
let readQueue: (() => Promise<{ data: Record<string, unknown> | null; error: unknown }>)[] = [];
let reads = 0;
vi.mock("./supabase/client", () => ({
  realtimeReady: async () => {},
  supabaseBrowser: () => ({
    channel: () => ({
      on() {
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
          abortSignal() {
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
const { __storeTesting, getLastActionOutcome, getLastActionStatus } = await import("./store");
import { degradedState } from "./degraded-policy";

const row = (version: number, order: number) => ({ version, active_session_id: "s1", paused_at: null, alert: null, progress_by_session: { s1: { currentOrder: order, startedAt: null } }, notes_overrides: {}, controller_id: null, controller_claimed_at: null, item_actuals: {} });
const ok = (r: Record<string, unknown>) => () => Promise.resolve({ data: r, error: null });
const deferred = () => {
  let resolve!: (v: { data: Record<string, unknown> | null; error: unknown }) => void;
  const p = new Promise<{ data: Record<string, unknown> | null; error: unknown }>((r) => (resolve = r));
  return { p, resolve };
};
let n = 0;
let fetchMock: ReturnType<typeof vi.fn>;
const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const setOnLine = (v: boolean) => vi.stubGlobal("navigator", { onLine: v });

/** The browser goes offline: the stubbed navigator says so AND the window "offline" event arrives. */
function goOffline(inst: Parameters<typeof __storeTesting.markBrowserOffline>[0]) {
  setOnLine(false);
  __storeTesting.markBrowserOffline(inst);
}
/** The browser comes back: navigator says online AND the window "online" event arrives. */
function goOnline(inst: Parameters<typeof __storeTesting.markBrowserOnline>[0]) {
  setOnLine(true);
  __storeTesting.markBrowserOnline(inst);
}

async function healthy(id?: string) {
  const inst = __storeTesting.getInstance(id ?? `off-${++n}`);
  statusCb = null;
  readQueue = [];
  reads = 0;
  await __storeTesting.openLiveStateChannel(inst);
  statusCb!("SUBSCRIBED");
  readQueue.push(ok(row(10, 2)));
  await __storeTesting.hydrate(inst);
  return inst;
}
const send = (inst: { eventId: string }) => __storeTesting.sendAction(inst.eventId, { action: "next", maxOrder: 5, clientId: "op-test0001" });
const allowed = (inst: Parameters<typeof __storeTesting.effectiveConnection>[0]) =>
  degradedState({ connection: __storeTesting.effectiveConnection(inst), liveKnown: true, catchingUp: inst.catchingUp, authorityUnknown: false, unresolvedCommands: 0 }).commandsAllowed;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", {}); // the store schedules automatic retries only in a browser
  setOnLine(true);
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, state: row(11, 3) }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browser-known offline stops live commands immediately", () => {
  it("offline right after a healthy view: refused locally before any transport, as a definite refusal (not unknown); the last view stays", async () => {
    const inst = await healthy();
    expect(allowed(inst)).toBe(true);
    goOffline(inst); // navigator.onLine === false and the window "offline" event
    expect(__storeTesting.effectiveConnection(inst)).toBe("disconnected");
    expect(allowed(inst)).toBe(false);
    expect(inst.catchingUp).toBe(true);
    expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(2); // not blanked
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const o = getLastActionOutcome(inst.eventId);
    expect(o).toMatchObject({ kind: "rejected", status: 0, code: "degraded" }); // definite local "no"
    expect(o).not.toMatchObject({ kind: "unknown" });
    expect(getLastActionStatus(inst.eventId)).toBeNull();
    expect((o as { message: string }).message).toMatch(/Nothing was sent, and nothing is saved to send later/);
  });

  it("offline before this screen existed (browser already offline at start): refused", async () => {
    setOnLine(false);
    const inst = await healthy();
    expect(inst.browserOffline).toBe(true);
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an offline state whose event never reached this screen is still honoured at the press, and makes the screen stricter", async () => {
    const inst = await healthy();
    expect(inst.browserOffline).toBe(false);
    setOnLine(false); // no "offline" event delivered
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inst.browserOffline).toBe(true);
    expect(inst.need).not.toBeNull();
  });

  it("two refused presses leave nothing queued: no transport during, none after the screen recovers", async () => {
    const inst = await healthy();
    goOffline(inst);
    await send(inst);
    await send(inst);
    readQueue.push(ok(row(10, 2)));
    goOnline(inst);
    await go(0);
    expect(allowed(inst)).toBe(true); // recovered through a validated read
    expect(fetchMock).not.toHaveBeenCalled(); // and nothing was replayed
  });
});

describe("browser online is not proof: the validated read is still required", () => {
  async function wentOffline() {
    const inst = await healthy();
    goOffline(inst);
    return inst;
  }

  it("online with a read that hangs: commands stay stopped through the deadline and afterwards; no transport", async () => {
    const inst = await wentOffline();
    readQueue.push(() => new Promise(() => {}));
    goOnline(inst);
    await go(0);
    expect(allowed(inst)).toBe(false);
    expect(await send(inst)).toBe(false);
    await go(8_100); // just past the 8 s read deadline (the backoff retry has not run yet)
    expect(inst.refreshError).toMatch(/didn't answer in time/);
    expect(allowed(inst)).toBe(false);
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("online with a failed read: stopped, backoff retry; the next good read releases it", async () => {
    const inst = await wentOffline();
    readQueue.push(() => Promise.resolve({ data: null, error: new Error("boom") }));
    goOnline(inst);
    await go(0);
    expect(inst.refreshError).toMatch(/Couldn't refresh/);
    expect(allowed(inst)).toBe(false);
    const readsBeforeRetry = reads;
    readQueue.push(ok(row(10, 2)));
    await go(1_100); // first backoff step
    expect(reads).toBe(readsBeforeRetry + 1);
    expect(allowed(inst)).toBe(true);
  });

  it("a read that STARTED before the offline signal cannot release it, however it ends; a read started after can", async () => {
    const inst = await healthy();
    const old = deferred();
    readQueue.push(() => old.p);
    void __storeTesting.hydrate(inst); // running
    goOffline(inst);
    readQueue.push(ok(row(10, 2))); // the read that will start after the signal
    goOnline(inst); // coalesced: the running read is too young to replace
    old.resolve({ data: row(10, 2), error: null }); // the OLD read answers late with a perfectly good row
    await go(0);
    await go(0);
    // the late old answer did not release it; the follow-up read, which started after the signal, did
    expect(reads).toBe(3);
    expect(allowed(inst)).toBe(true);
  });

  it("online with an OLDER-version read: rejected as older, so it cannot release the need", async () => {
    const inst = await wentOffline();
    readQueue.push(ok(row(7, 1))); // behind what this screen already knows (10)
    goOnline(inst);
    await go(0);
    expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(2); // the older row was not applied
    expect(allowed(inst)).toBe(false);
    expect(inst.need).not.toBeNull();
    readQueue.push(ok(row(10, 2)));
    await go(1_100);
    expect(allowed(inst)).toBe(true);
  });

  it("online with a fresh read releases it, and the next explicit press is then sent exactly once", async () => {
    const inst = await wentOffline();
    readQueue.push(ok(row(12, 3)));
    goOnline(inst);
    await go(0);
    expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(3);
    expect(allowed(inst)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled(); // reconnecting replayed nothing
    await send(inst);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("flapping offline/online many times starts no storm of reads and never loosens the need; one read after the last offline releases it", async () => {
    const inst = await healthy();
    const hang = deferred();
    readQueue.push(() => hang.p); // the first online's read hangs; every further online coalesces onto it
    reads = 0;
    for (let i = 0; i < 8; i++) {
      goOffline(inst);
      goOnline(inst);
      setOnLine(false); // it drops again before any answer
      expect(await send(inst)).toBe(false); // (this press sees navigator offline and re-marks it)
    }
    goOffline(inst);
    await go(0);
    expect(reads).toBeLessThanOrEqual(1);
    expect(allowed(inst)).toBe(false);
    readQueue.push(ok(row(10, 2)));
    goOnline(inst);
    hang.resolve({ data: row(10, 2), error: null }); // the hung read from before the LAST offline ends: it must not release
    await go(0);
    await go(1_600);
    expect(reads).toBeLessThanOrEqual(3);
    expect(allowed(inst)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the visible stop (offlineHold) follows the same rule", () => {
  it("set the moment the browser goes offline; still set after online while the read is older/failed; cleared only by the applied fresh read", async () => {
    const inst = await healthy();
    expect(inst.offlineHold).toBe(false);
    goOffline(inst);
    expect(inst.offlineHold).toBe(true);
    readQueue.push(ok(row(7, 1))); // older read
    goOnline(inst);
    await go(0);
    expect(inst.browserOffline).toBe(false);
    expect(inst.offlineHold).toBe(true); // online alone, and an older read, do not lift it
    readQueue.push(ok(row(10, 2)));
    await go(1_100);
    expect(inst.offlineHold).toBe(false);
  });

  it("other degraded causes (a missed change) do NOT set it: those keep their existing enabled-then-refused behaviour", async () => {
    const inst = await healthy();
    const gap = deferred();
    readQueue.push(() => gap.p);
    statusCb!("CHANNEL_ERROR");
    statusCb!("SUBSCRIBED"); // reconnect: needs a fresh read
    await go(0);
    expect(inst.catchingUp).toBe(true);
    expect(inst.offlineHold).toBe(false);
  });
});

// R1-F1 residual: a read that COMPLETES while the browser still reports offline (a visibility refresh, a manual Retry, a late answer)
// must not consume the recovery requirement. Online then raises an explicit one that only a read started after it can satisfy.
describe("reads that complete while the browser remains offline cannot release recovery", () => {
  /** The three ways a valid read can complete during the offline period. */
  const OFFLINE_READS: [string, (inst: Awaited<ReturnType<typeof healthy>>) => Promise<void>][] = [
    ["a visibility refresh", async (inst) => { readQueue.push(ok(row(10, 2))); await __storeTesting.hydrate(inst); }],
    ["a manual Retry", async (inst) => { readQueue.push(ok(row(10, 2))); __storeTesting.retryRecovery(inst.eventId); await go(0); }],
    ["a late answer to a read that started before the offline signal", async () => {}], // handled in its own test below (needs ordering)
  ];
  // The invariant the correction restores: the visible hold never outlives its requirement while the browser is online.
  const consistent = (inst: Awaited<ReturnType<typeof healthy>>) => {
    if (inst.offlineHold && !inst.browserOffline) expect(inst.need, "offlineHold set with no requirement behind it").not.toBeNull();
    if (!inst.offlineHold) expect(inst.browserOffline).toBe(false);
  };

  for (const [name, doRead] of OFFLINE_READS.slice(0, 2)) {
    it(`${name} while offline: valid data is applied but the need, hold and gate stay; online + a HUNG read keeps dispatch stopped; online + a fresh read releases both`, async () => {
      const inst = await healthy();
      goOffline(inst);
      await doRead(inst);
      expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(2); // the data itself is fine and kept
      expect(inst.need).not.toBeNull(); // but it did not consume recovery
      expect(inst.catchingUp).toBe(true);
      expect(inst.offlineHold).toBe(true);
      expect(allowed(inst)).toBe(false);
      consistent(inst);
      // online, and the next read hangs
      const hang = deferred();
      readQueue.push(() => hang.p);
      goOnline(inst);
      await go(0);
      consistent(inst);
      expect(inst.need).not.toBeNull(); // an explicit requirement was raised by the online event
      expect(inst.catchingUp).toBe(true);
      expect(inst.offlineHold).toBe(true);
      expect(allowed(inst)).toBe(false); // gate closed: the shared dispatch contract matches the visible hold
      expect(await send(inst)).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled(); // zero transport while online recovery is unresolved
      await go(8_100);
      expect(allowed(inst)).toBe(false);
      expect(await send(inst)).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      consistent(inst);
      // a fresh online read releases BOTH the command gate and the visible hold
      readQueue.push(ok(row(11, 3)));
      await go(10_100); // past the longest backoff step (10 s)
      expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(3);
      expect(inst.need).toBeNull();
      expect(inst.catchingUp).toBe(false);
      expect(inst.offlineHold).toBe(false);
      expect(allowed(inst)).toBe(true);
      consistent(inst);
      expect(fetchMock).not.toHaveBeenCalled(); // recovery replayed nothing
    });

    it(`${name} while offline, then online with an immediately successful read: the visible hold is released, not stranded`, async () => {
      const inst = await healthy();
      goOffline(inst);
      await doRead(inst);
      readQueue.push(ok(row(12, 4)));
      goOnline(inst);
      await go(0);
      expect(inst.cachedState.progressBySession.s1?.currentOrder).toBe(4);
      expect(inst.need).toBeNull();
      expect(inst.offlineHold).toBe(false);
      expect(allowed(inst)).toBe(true);
      consistent(inst);
    });
  }

  it("a late answer to a read that started before the offline signal, arriving while still offline, cannot release it either", async () => {
    const inst = await healthy();
    const late = deferred();
    readQueue.push(() => late.p);
    void __storeTesting.hydrate(inst); // running when the browser goes offline
    goOffline(inst);
    late.resolve({ data: row(10, 2), error: null }); // answers while the browser still says offline
    await go(0);
    expect(inst.need).not.toBeNull();
    expect(inst.offlineHold).toBe(true);
    expect(allowed(inst)).toBe(false);
    const hang = deferred();
    readQueue.push(() => hang.p);
    goOnline(inst);
    await go(0);
    expect(allowed(inst)).toBe(false);
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    consistent(inst);
  });

  it("an answer from the offline period that is delivered AFTER the browser is online again still cannot release the online requirement", async () => {
    const inst = await healthy();
    const stale = deferred();
    readQueue.push(() => stale.p);
    void __storeTesting.hydrate(inst); // started during the healthy period / before the online signal
    goOffline(inst);
    const hang = deferred();
    readQueue.push(() => hang.p);
    goOnline(inst); // raises the new requirement; the running read is too young to replace, so a follow-up read is queued behind it
    stale.resolve({ data: row(10, 2), error: null }); // the pre-transition answer arrives now that the browser is online
    await go(0);
    expect(inst.need).not.toBeNull(); // read began before the requirement: cannot satisfy it
    expect(inst.offlineHold).toBe(true);
    expect(allowed(inst)).toBe(false);
    expect(await send(inst)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    consistent(inst);
  });

  it("flapping with successful offline-period reads in between never strands the hold or opens the gate early", async () => {
    const inst = await healthy();
    for (let i = 0; i < 4; i++) {
      goOffline(inst);
      readQueue.push(ok(row(10, 2)));
      await __storeTesting.hydrate(inst);
      expect(allowed(inst)).toBe(false);
      consistent(inst);
      const hang = deferred();
      readQueue.push(() => hang.p);
      goOnline(inst);
      await go(0);
      expect(allowed(inst)).toBe(false);
      expect(await send(inst)).toBe(false);
      consistent(inst);
    }
    goOffline(inst);
    goOnline(inst);
    readQueue.push(ok(row(10, 2)));
    await go(8_100);
    await go(10_100);
    expect(inst.offlineHold).toBe(false);
    expect(allowed(inst)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("contexts are independent", () => {
  it("one event's offline state does not stop another event's screen", async () => {
    const a = await healthy("ctx-a");
    const b = await healthy("ctx-b");
    __storeTesting.markBrowserOffline(a); // that event's store only; the browser itself still reports online here
    expect(a.browserOffline).toBe(true);
    expect(await send(a)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    await send(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(b.browserOffline).toBe(false);
    expect(allowed(b)).toBe(true);
  });
});
