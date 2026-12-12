import { describe, expect, it } from "vitest";
import {
  ReferenceClock,
  RESYNC_INTERVAL_MS,
  SAMPLE_COUNT,
  SAMPLE_TIMEOUT_MS,
  STALE_AFTER_MS,
  takeSample,
  validateServerTime,
  type ClockDeps,
  type TimeResponse,
} from "./reference-clock";
import { computeCountdown } from "../use-countdown";

// ---------------------------------------------------------------------------
// A controlled environment: true server time S advances with monotonic time;
// the device wall clock is S + skew and can be moved independently (a user
// changing the clock). Timers fire on monotonic time. Responses are scripted
// and may be delayed, fail, or never settle.
// ---------------------------------------------------------------------------
const SERVER_BASE = Date.UTC(2026, 9, 23, 18, 0, 0);

type Reply =
  | { kind: "ok"; rtt?: number }
  | { kind: "http"; status: number }
  | { kind: "body"; body: unknown }
  | { kind: "network" }
  | { kind: "stall-headers" }
  | { kind: "stall-body" };

function env(opts: { skew?: number } = {}) {
  let mono = 1_000;
  let skew = opts.skew ?? 0;
  let seq = 0;
  const timers = new Map<number, { due: number; fn: () => void }>();
  const replies: Reply[] = [];
  let defaultReply: Reply = { kind: "ok", rtt: 40 };
  let fetchCount = 0;
  const serverAt = (m: number) => SERVER_BASE + m;

  const schedule = (fn: () => void, ms: number) => {
    const id = ++seq;
    timers.set(id, { due: mono + Math.max(0, ms), fn });
    return id;
  };

  const deps: ClockDeps = {
    wallNow: () => serverAt(mono) + skew,
    monoNow: () => mono,
    setTimeout: (fn, ms) => schedule(fn, ms),
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
    fetchTime: (signal) => {
      fetchCount++;
      const reply = replies.shift() ?? defaultReply;
      return new Promise<TimeResponse>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        if (reply.kind === "network") return schedule(() => reject(new TypeError("Failed to fetch")), 10);
        if (reply.kind === "stall-headers") return;
        const rtt = reply.kind === "ok" ? reply.rtt ?? 40 : 20;
        schedule(() => {
          if (reply.kind === "http") return resolve({ ok: false, status: reply.status, json: async () => ({}) });
          if (reply.kind === "stall-body") return resolve({ ok: true, status: 200, json: () => new Promise(() => {}) });
          if (reply.kind === "body") return resolve({ ok: true, status: 200, json: async () => reply.body });
          // The server stamped its time at the midpoint of the round trip.
          resolve({ ok: true, status: 200, json: async () => ({ serverTime: serverAt(mono - rtt / 2) }) });
        }, rtt);
      });
    },
  };

  async function flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  return {
    deps,
    server: () => serverAt(mono),
    get mono() {
      return mono;
    },
    setSkew: (s: number) => {
      skew = s;
    },
    queue: (...r: Reply[]) => replies.push(...r),
    setDefault: (r: Reply) => {
      defaultReply = r;
    },
    fetches: () => fetchCount,
    timerCount: () => timers.size,
    /** Advance monotonic time, firing due timers in order. */
    async advance(ms: number) {
      const end = mono + ms;
      await flush();
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        timers.delete(next[0]);
        mono = Math.max(mono, next[1].due);
        next[1].fn();
        await flush();
      }
      mono = end;
      await flush();
    },
    /** Advance monotonic time WITHOUT firing timers (background throttling). */
    skipWithoutTimers(ms: number) {
      mono += ms;
    },
  };
}

function started(e: ReturnType<typeof env>) {
  const clock = new ReferenceClock(e.deps);
  let notifications = 0;
  const unsubscribe = clock.subscribe(() => notifications++);
  return { clock, unsubscribe, notifications: () => notifications };
}

const SYNC_BURST_MS = SAMPLE_COUNT * 50;

describe("sample validation", () => {
  it("accepts only a finite, credible numeric serverTime", () => {
    expect(validateServerTime({ serverTime: SERVER_BASE })).toBe(SERVER_BASE);
    for (const bad of [null, {}, { serverTime: "1" }, { serverTime: NaN }, { serverTime: Infinity }, { serverTime: 0 }, { serverTime: 9e15 }, "x"]) {
      expect(validateServerTime(bad)).toBeNull();
    }
  });

  it("a stalled body is bounded by the sample timeout", async () => {
    const e = env();
    e.queue({ kind: "stall-body" });
    const p = takeSample(e.deps);
    let result: Awaited<typeof p> | null = null;
    void p.then((r) => (result = r));
    await e.advance(SAMPLE_TIMEOUT_MS - 1);
    expect(result).toBeNull();
    await e.advance(1);
    expect(result).toEqual({ ok: false, reason: "timeout" });
  });
});

describe("check 1: skewed device clocks agree after sync", () => {
  it("+120 s, −120 s and 0 s wall skew give the same countdown within 1 s", async () => {
    const startedAt = new Date(SERVER_BASE + 30_000).toISOString(); // cue started 30 s after base, server time
    const results: number[] = [];
    for (const skew of [120_000, -120_000, 0]) {
      const e = env({ skew });
      const { clock } = started(e);
      await e.advance(SYNC_BURST_MS);
      expect(clock.getSnapshot().status).toBe("synced");
      await e.advance(600_000 - e.mono); // same observation moment for all three
      const estimate = clock.now();
      expect(Math.abs(estimate - e.server())).toBeLessThanOrEqual(25); // within rtt/2 = 20 ms (+ rounding)
      results.push(computeCountdown(estimate, startedAt, 20, null).remainingSeconds);
      const offset = clock.getSnapshot().deviceOffsetMs!;
      expect(Math.abs(offset - skew)).toBeLessThanOrEqual(25);
    }
    expect(Math.max(...results) - Math.min(...results)).toBeLessThanOrEqual(1);
  });

  it("before the first success it is explicitly unsynchronized and uses the device clock", async () => {
    const e = env({ skew: 120_000 });
    e.setDefault({ kind: "network" });
    const { clock } = started(e);
    expect(clock.getSnapshot().status).toBe("unsynchronized");
    await e.advance(SYNC_BURST_MS * 2);
    const s = clock.getSnapshot();
    expect(s.status).toBe("unsynchronized");
    expect(s.ageMs).toBeNull();
    expect(clock.now() - e.server()).toBe(120_000);
  });
});

describe("check 2: wall clock changes after sync can't move the countdown", () => {
  it("forward/back wall jumps leave now() on server time; a resync during skew doesn't double-correct", async () => {
    const e = env({ skew: 120_000 });
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    const before = clock.now() - e.server();
    e.setDefault({ kind: "ok", rtt: 400 }); // slow enough to observe the in-between state
    e.setSkew(120_000 + 3_600_000); // user moves the wall clock an hour forward
    expect(clock.now() - e.server()).toBeCloseTo(before, 0);
    await e.advance(1_000); // the tick notices the change and starts a resync
    expect(clock.getSnapshot().deviceOffsetCurrent).toBe(false); // old offset no longer presented as current
    expect(clock.getSnapshot().syncing).toBe(true);
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25); // countdown unaffected meanwhile
    await e.advance(SAMPLE_COUNT * 400 + 10);
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25);
    expect(clock.getSnapshot().deviceOffsetCurrent).toBe(true);
    expect(Math.abs(clock.getSnapshot().deviceOffsetMs! - (120_000 + 3_600_000))).toBeLessThanOrEqual(25);
    e.setSkew(-500_000); // and back
    await e.advance(2_000 + SYNC_BURST_MS);
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25);
  });
});

describe("check 3: Hold / not-started / zero / overrun contracts (pure countdown)", () => {
  const start = new Date(SERVER_BASE).toISOString();
  it("Hold freezes at the authoritative pause timestamp regardless of now", () => {
    const paused = new Date(SERVER_BASE + 65_000).toISOString();
    expect(computeCountdown(SERVER_BASE + 999_999, start, 5, paused).remainingSeconds).toBe(300 - 65);
    expect(computeCountdown(SERVER_BASE + 70_000, start, 5, paused).remainingSeconds).toBe(300 - 65);
  });
  it("not started and pre-mount show the full duration; zero and overrun behave", () => {
    expect(computeCountdown(SERVER_BASE, null, 5, null)).toMatchObject({ remainingSeconds: 300, isOverrun: false, label: "05:00" });
    expect(computeCountdown(null, start, 5, null)).toMatchObject({ remainingSeconds: 300, label: "05:00" });
    expect(computeCountdown(SERVER_BASE + 10_000, start, 0, null)).toMatchObject({ remainingSeconds: -10, isOverrun: true, fraction: 0 });
    expect(computeCountdown(SERVER_BASE + 361_000, start, 5, null)).toMatchObject({ remainingSeconds: -61, isOverrun: true, label: "01:01" });
  });
  it("a clock correction never writes: the clock has no mutation API beyond sampling GETs", () => {
    const methods = Object.getOwnPropertyNames(ReferenceClock.prototype);
    expect(methods.filter((m) => /^(post|patch|put|delete|write|save)/i.test(m))).toEqual([]);
  });
});

describe("check 4: failures are bounded and recover", () => {
  it("HTTP error, malformed, non-finite, network and stalled body: burst ends within bounded time, no storm", async () => {
    const e = env();
    e.queue({ kind: "http", status: 503 }, { kind: "body", body: { nope: 1 } }, { kind: "body", body: { serverTime: Number.NaN } }, { kind: "network" }, { kind: "stall-body" });
    e.setDefault({ kind: "network" });
    const { clock } = started(e);
    await e.advance(SAMPLE_TIMEOUT_MS + 500);
    const s = clock.getSnapshot();
    expect(s.syncing).toBe(false); // never stuck in flight
    expect(s.status).toBe("unsynchronized");
    expect(s.lastFailure).toBe("timeout");
    expect(e.fetches()).toBe(SAMPLE_COUNT);
    await e.advance(9_000);
    expect(e.fetches()).toBe(SAMPLE_COUNT); // no retry storm before the 10 s backoff
    await e.advance(1_100);
    expect(e.fetches()).toBe(SAMPLE_COUNT * 2);
  });

  it("stalled headers are bounded too", async () => {
    const e = env();
    e.setDefault({ kind: "stall-headers" });
    const { clock } = started(e);
    await e.advance(SAMPLE_COUNT * SAMPLE_TIMEOUT_MS + 10);
    expect(clock.getSnapshot().syncing).toBe(false);
    expect(clock.getSnapshot().lastFailure).toBe("timeout");
  });

  it("with a previous reference, failure keeps time advancing, turns stale, and a later success restores it", async () => {
    const e = env({ skew: -120_000 });
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    e.setDefault({ kind: "http", status: 500 });
    await e.advance(STALE_AFTER_MS - 1_000);
    expect(clock.getSnapshot().status).toBe("synced");
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25); // still advancing, not reset or frozen
    await e.advance(2_000 + SYNC_BURST_MS);
    const stale = clock.getSnapshot();
    expect(stale.status).toBe("stale");
    expect(stale.ageMs).toBeGreaterThan(STALE_AFTER_MS);
    expect(stale.deviceOffsetMs).not.toBeNull(); // known information not blanked
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25);
    e.setDefault({ kind: "ok", rtt: 30 });
    clock.sync("manual");
    await e.advance(SYNC_BURST_MS);
    expect(clock.getSnapshot().status).toBe("synced");
    expect(clock.getSnapshot().ageMs).toBeLessThan(1_000);
  });
});

describe("check 5: throttling, resume and suspend", () => {
  it("missed ticks don't matter: now() is computed from reference time", async () => {
    const e = env({ skew: 120_000 });
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    e.skipWithoutTimers(95_000); // background tab: no ticks ran
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25);
  });

  it("returning to the page after a while resamples; a quick return doesn't", async () => {
    const e = env();
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    const n = e.fetches();
    clock.resume("resume");
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(n); // recently synced: no burst
    e.skipWithoutTimers(70_000);
    clock.resume("resume");
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(n + SAMPLE_COUNT);
  });

  it("wall time jumping ahead of monotonic time between ticks (suspend) is flagged and resynced", async () => {
    const e = env();
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    e.setDefault({ kind: "ok", rtt: 400 });
    const n = e.fetches();
    // Simulate a platform whose monotonic clock paused during sleep: wall moved 10 min, monotonic 1 s.
    e.setSkew(600_000);
    await e.advance(1_000);
    expect(clock.getSnapshot().discontinuity).toBe(true); // disclosed while rechecking
    expect(clock.getSnapshot().syncing).toBe(true);
    await e.advance(SAMPLE_COUNT * 400 + 10);
    expect(e.fetches()).toBe(n + SAMPLE_COUNT);
    expect(clock.getSnapshot().discontinuity).toBe(false);
  });
});

describe("check 6: one sampling cycle per document, clean lifecycle", () => {
  it("simultaneous subscribers share one burst and one tick", async () => {
    const e = env();
    const clock = new ReferenceClock(e.deps);
    const offs = [clock.subscribe(() => {}), clock.subscribe(() => {}), clock.subscribe(() => {})];
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(SAMPLE_COUNT);
    expect(e.timerCount()).toBe(2); // one tick + one resync schedule
    offs.forEach((off) => off());
    expect(e.timerCount()).toBe(0); // nothing leaks after the last unsubscribe
  });

  it("sequential remount within the cadence reuses the reference without a new burst", async () => {
    const e = env();
    const clock = new ReferenceClock(e.deps);
    let off = clock.subscribe(() => {});
    await e.advance(SYNC_BURST_MS);
    off();
    off = clock.subscribe(() => {});
    await e.advance(1_000);
    expect(e.fetches()).toBe(SAMPLE_COUNT);
    expect(clock.getSnapshot().status).toBe("synced");
    off();
    e.skipWithoutTimers(RESYNC_INTERVAL_MS);
    off = clock.subscribe(() => {});
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(SAMPLE_COUNT * 2); // older than the cadence: resampled
    off();
  });

  it("unsubscribing mid-burst aborts it; its late answers can't overwrite a newer generation", async () => {
    const e = env({ skew: 50_000 });
    e.setDefault({ kind: "ok", rtt: 200 });
    const clock = new ReferenceClock(e.deps);
    let notified = 0;
    let off = clock.subscribe(() => notified++);
    await e.advance(100); // first request in flight
    off();
    const afterStop = notified;
    await e.advance(5_000);
    expect(notified).toBe(afterStop); // no post-disposal updates
    expect(clock.getSnapshot().status).toBe("unsynchronized");
    expect(clock.getSnapshot().lastFailure).toBeNull(); // the aborted burst isn't counted as a failure
    e.setDefault({ kind: "ok", rtt: 40 });
    off = clock.subscribe(() => notified++);
    await e.advance(SYNC_BURST_MS);
    expect(clock.getSnapshot().status).toBe("synced");
    off();
  });

  it("manual retry and resume bursts are deduplicated while one is in flight", async () => {
    const e = env();
    e.setDefault({ kind: "ok", rtt: 100 });
    const { clock } = started(e);
    clock.sync("manual");
    clock.resume("online");
    clock.sync("manual");
    await e.advance(SAMPLE_COUNT * 100 + 10);
    expect(e.fetches()).toBe(SAMPLE_COUNT);
  });
});

describe("retry pacing while failing", () => {
  it("visibility/online flapping during failures doesn't add bursts beyond the backoff", async () => {
    const e = env();
    e.setDefault({ kind: "http", status: 503 });
    const { clock } = started(e);
    await e.advance(500);
    const afterFirst = e.fetches();
    for (let i = 0; i < 6; i++) {
      clock.resume("resume");
      clock.resume("online");
      await e.advance(1_000);
    }
    expect(e.fetches()).toBe(afterFirst); // still inside the 10 s backoff
    await e.advance(4_000);
    expect(e.fetches()).toBe(afterFirst + SAMPLE_COUNT); // the scheduled retry
    clock.sync("manual"); // a manual Retry is always allowed
    await e.advance(500);
    expect(e.fetches()).toBe(afterFirst + SAMPLE_COUNT * 2);
  });
});

describe("retry pacing survives repeated resume and remount while stale (browser-found storm)", () => {
  it("repeated visibility/online events every 12 s and remounts never exceed the backoff", async () => {
    const e = env();
    const clock = new ReferenceClock(e.deps);
    let off = clock.subscribe(() => {});
    await e.advance(SYNC_BURST_MS); // synced
    e.setDefault({ kind: "http", status: 503 });
    // Run 30 minutes failing, with a resume + online event and a remount every 12 s.
    const burstStarts: number[] = [];
    let last = e.fetches();
    for (let t = 0; t < 30 * 60_000; t += 12_000) {
      off();
      off = clock.subscribe(() => {});
      clock.resume("resume");
      clock.resume("online");
      await e.advance(12_000);
      if (e.fetches() > last) burstStarts.push(t);
      last = e.fetches();
    }
    expect(clock.getSnapshot().status).toBe("stale");
    // Scheduled resync at 5 min, then retries at most every 10/30/60/120 s:
    // over 30 min that's far fewer than the 150 a 12 s storm would produce.
    expect(burstStarts.length).toBeLessThanOrEqual(1 + 3 + Math.ceil((30 * 60_000) / 120_000));
    const gaps = burstStarts.slice(1).map((b, i) => b - burstStarts[i]);
    expect(Math.min(...gaps.slice(4))).toBeGreaterThanOrEqual(108_000); // steady state ≈ 120 s (12 s step granularity)
    off();
  });
});

// ---------------------------------------------------------------------------
// KF-003 R1
// ---------------------------------------------------------------------------

/** Burst start times (ms from `from`) inferred from fetch counts sampled after each step. */
async function burstStartsWhile(e: ReturnType<typeof env>, totalMs: number, stepMs: number, eachStep: () => void) {
  const starts: number[] = [];
  let last = e.fetches();
  for (let t = 0; t < totalMs; t += stepMs) {
    eachStep();
    await e.advance(stepMs);
    if (e.fetches() > last) starts.push(t);
    last = e.fetches();
  }
  return starts;
}

describe("R1 M1: automatic requests obey the backoff at the sync() boundary", () => {
  it("a consumer's automatic request (registration on mount) can't restart bursts during backoff; manual Retry still can", async () => {
    const e = env();
    e.setDefault({ kind: "http", status: 503 });
    const { clock } = started(e);
    await e.advance(500);
    const n = e.fetches();
    clock.sync("request");
    clock.sync("resume");
    clock.sync("online");
    clock.sync("discontinuity");
    await e.advance(1_000);
    expect(e.fetches()).toBe(n);
    clock.sync("manual");
    await e.advance(1_000);
    expect(e.fetches()).toBe(n + SAMPLE_COUNT);
  });

  it("an automatic request is skipped while a recent, undisturbed reference exists", async () => {
    const e = env();
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    const n = e.fetches();
    clock.sync("request");
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(n);
    e.skipWithoutTimers(70_000);
    clock.sync("request"); // older than a minute: allowed
    await e.advance(SYNC_BURST_MS);
    expect(e.fetches()).toBe(n + SAMPLE_COUNT);
  });

  it("registration-style remount + request every 12 s, with another consumer alive, matches the no-remount baseline", async () => {
    const TOTAL = 12 * 60_000; // includes several steady-state 120 s backoffs
    const baselineEnv = env();
    baselineEnv.setDefault({ kind: "http", status: 503 });
    const base = new ReferenceClock(baselineEnv.deps);
    const baseOff = base.subscribe(() => {});
    const baseline = await burstStartsWhile(baselineEnv, TOTAL, 12_000, () => {});

    const e = env();
    e.setDefault({ kind: "http", status: 503 });
    const clock = new ReferenceClock(e.deps);
    const keepAlive = clock.subscribe(() => {}); // e.g. the operator's shell clock
    let output = clock.subscribe(() => {});
    const remounting = await burstStartsWhile(e, TOTAL, 12_000, () => {
      output();
      output = clock.subscribe(() => {});
      clock.sync("request"); // what use-register-display → useTimeSync().resync does
    });

    expect(remounting).toEqual(baseline);
    const gaps = remounting.slice(1).map((b, i) => b - remounting[i]);
    expect(gaps.slice(3).length).toBeGreaterThanOrEqual(3);
    for (const g of gaps.slice(3)) expect(g).toBeGreaterThanOrEqual(108_000);
    baseOff();
    keepAlive();
    output();
  });
});

describe("R1 M2: one effective health state through discontinuity, slow recheck, backoff and recovery", () => {
  it("synced → discontinuity → stalled recheck → failure/backoff → manual recovery", async () => {
    const e = env();
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    expect(clock.getSnapshot().health).toBe("synced");

    // The time service now stalls, then the test tab's wall clock jumps +600 s.
    e.setDefault({ kind: "stall-headers" });
    e.setSkew(600_000);
    await e.advance(1_000);
    let s = clock.getSnapshot();
    expect(s.health).toBe("uncertain"); // never "synced" while a suspected sleep is unresolved
    expect(s.status).toBe("synced"); // age alone is fine, which is why UI must use health
    expect(s.syncing).toBe(true);
    expect(s.retryInMs).toBeNull();
    expect(s.deviceOffsetCurrent).toBe(false);

    // Every sample times out: the burst ends and the clock waits to retry.
    await e.advance(SAMPLE_COUNT * SAMPLE_TIMEOUT_MS);
    s = clock.getSnapshot();
    expect(s.health).toBe("uncertain");
    expect(s.syncing).toBe(false);
    expect(s.lastFailure).toBe("timeout");
    expect(s.retryInMs).toBeGreaterThan(0);
    expect(s.retryInMs).toBeLessThanOrEqual(10_000);

    // A person presses Retry and the service answers: everything agrees again.
    e.setDefault({ kind: "ok", rtt: 40 });
    clock.sync("manual");
    expect(clock.getSnapshot().syncing).toBe(true);
    await e.advance(SYNC_BURST_MS);
    s = clock.getSnapshot();
    expect(s.health).toBe("synced");
    expect(s.discontinuity).toBe(false);
    expect(s.deviceOffsetCurrent).toBe(true);
    expect(s.retryInMs).toBeNull();
    expect(Math.abs((s.deviceOffsetMs ?? 0) - 600_000)).toBeLessThanOrEqual(25);
  });

  it("age-stale: stale alone reads stale; a discontinuity on top reads uncertain; success restores synced", async () => {
    const e = env();
    const { clock } = started(e);
    await e.advance(SYNC_BURST_MS);
    e.setDefault({ kind: "http", status: 503 });
    await e.advance(STALE_AFTER_MS + 1_000);
    expect(clock.getSnapshot().health).toBe("stale");
    e.setSkew(600_000);
    await e.advance(1_000);
    expect(clock.getSnapshot().health).toBe("uncertain");
    e.setDefault({ kind: "ok", rtt: 40 });
    clock.sync("manual");
    await e.advance(SYNC_BURST_MS);
    expect(clock.getSnapshot().health).toBe("synced");
  });

  it("first-use failure is unsynchronized, with a retry countdown rather than 'checking'", async () => {
    const e = env();
    e.setDefault({ kind: "http", status: 503 });
    const { clock } = started(e);
    expect(clock.getSnapshot()).toMatchObject({ health: "unsynchronized", syncing: true, retryInMs: null });
    await e.advance(500);
    expect(clock.getSnapshot()).toMatchObject({ health: "unsynchronized", syncing: false, lastFailure: "http 503" });
    expect(clock.getSnapshot().retryInMs).toBeGreaterThan(0);
  });
});

describe("R1 L1: cancelling a sample whose body never settles", () => {
  it("last unsubscribe during a stalled body clears every timer at once", async () => {
    const e = env();
    e.setDefault({ kind: "stall-body" });
    const clock = new ReferenceClock(e.deps);
    const off = clock.subscribe(() => {});
    await e.advance(100); // headers arrived; body stalls; sample deadline pending
    expect(e.timerCount()).toBeGreaterThan(0);
    off();
    expect(e.timerCount()).toBe(0); // synchronously: no 4 s deadline left behind
    await e.advance(SAMPLE_TIMEOUT_MS);
    expect(e.timerCount()).toBe(0);
    expect(clock.getSnapshot().lastFailure).toBeNull(); // not counted as a failure
  });

  it("stop/remount while the body stalls: the new subscription's result wins", async () => {
    const e = env({ skew: 30_000 });
    e.setDefault({ kind: "stall-body" });
    const clock = new ReferenceClock(e.deps);
    let off = clock.subscribe(() => {});
    await e.advance(100);
    off();
    e.setDefault({ kind: "ok", rtt: 40 });
    off = clock.subscribe(() => {});
    await e.advance(SYNC_BURST_MS);
    expect(clock.getSnapshot().health).toBe("synced");
    expect(Math.abs(clock.now() - e.server())).toBeLessThanOrEqual(25);
    off();
  });

  it("an already-aborted outer signal returns immediately without fetching or arming a deadline", async () => {
    const e = env();
    const ac = new AbortController();
    ac.abort();
    expect(await takeSample(e.deps, ac.signal)).toEqual({ ok: false, reason: "aborted" });
    expect(e.fetches()).toBe(0);
    expect(e.timerCount()).toBe(0);
  });
});
