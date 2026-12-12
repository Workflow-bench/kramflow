import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiAvailability, CHECK_TIMEOUT_MS, MANUAL_MIN_GAP_MS, OFF_RECHECK_MS, ON_RECHECK_MS, RETRY_DELAYS_MS } from "./ai-availability";

// The regression for "the AI buttons disappeared": the old hook cached its
// FIRST answer for the page's life, so one failed request hid every AI entry
// point until a reload. These tests drive the real store with a scripted fetch
// and fake timers.
type Pending = { resolve: (r: Response) => void; reject: (e: unknown) => void; signal: AbortSignal };
let pending: Pending[];
let clock: number;

function make() {
  const a = new AiAvailability({
    fetch: ((_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        pending.push({ resolve, reject, signal: init!.signal! });
        init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as never,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as never),
    now: () => clock,
  });
  return a;
}
const ok = (enabled: unknown) => new Response(JSON.stringify({ enabled }), { status: 200 });
const flush = () => vi.advanceTimersByTimeAsync(0);
const tick = async (ms: number) => {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => { vi.useFakeTimers(); pending = []; clock = 1_000_000; });
afterEach(() => vi.useRealTimers());

describe("AI availability", () => {
  it("starts unknown (nothing flashes), then reflects the server's definite answer", async () => {
    const a = make();
    expect(a.getSnapshot()).toBe("unknown");
    a.start(); a.start(); // many components, one request
    expect(pending).toHaveLength(1);
    pending[0].resolve(ok(true)); await flush();
    expect(a.getSnapshot()).toBe("on");
    const b = make(); b.start(); pending[1].resolve(ok(false)); await flush();
    expect(b.getSnapshot()).toBe("off");
  });

  it("the server says off (no key): that is 'off', which the UI explains, not hides silently", async () => {
    const a = make(); a.start(); pending[0].resolve(ok(false)); await flush();
    expect(a.getSnapshot()).toBe("off");
    expect(pending).toHaveLength(1); // a definite answer needs no retries
  });

  it.each([
    ["a network error", (p: Pending) => p.reject(new TypeError("Failed to fetch"))],
    ["a 500", (p: Pending) => p.resolve(new Response("boom", { status: 500 }))],
    ["a 401", (p: Pending) => p.resolve(new Response("{}", { status: 401 }))],
    ["a login page (non-JSON 200)", (p: Pending) => p.resolve(new Response("<html>", { status: 200 }))],
    ["JSON without a boolean", (p: Pending) => p.resolve(new Response(JSON.stringify({ enabled: "yes" }), { status: 200 }))],
  ])("%s is 'unreachable', never 'off'", async (_n, fail) => {
    const a = make(); a.start();
    fail(pending[0]); await flush();
    expect(a.getSnapshot()).toBe("unreachable");
  });

  it("the old failure mode: one dropped request no longer hides AI for the page's life; a retry recovers it", async () => {
    const a = make(); a.start();
    pending[0].reject(new TypeError("server restarting")); await flush();
    expect(a.getSnapshot()).toBe("unreachable");
    await tick(RETRY_DELAYS_MS[0] + 1);
    expect(pending).toHaveLength(2);
    pending[1].resolve(ok(true)); await flush();
    expect(a.getSnapshot()).toBe("on");
  });

  it("retries are bounded: three backoff retries, then silence until the person returns or asks", async () => {
    const a = make(); a.start();
    for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
      pending[i].reject(new TypeError("down")); await flush();
      await tick(RETRY_DELAYS_MS[i] ?? 0 + 1);
      await tick(1);
    }
    expect(pending).toHaveLength(1 + RETRY_DELAYS_MS.length);
    await tick(10 * 60_000);
    expect(pending).toHaveLength(1 + RETRY_DELAYS_MS.length); // no storm, no endless polling
    expect(a.getSnapshot()).toBe("unreachable");
  });

  it("a hung status request is aborted at its deadline and counts as a failure", async () => {
    const a = make(); a.start();
    await tick(CHECK_TIMEOUT_MS + 1);
    expect(pending[0].signal.aborted).toBe(true);
    expect(a.getSnapshot()).toBe("unreachable");
  });

  it("a known 'on' survives a failed re-check (a blip does not hide working features)", async () => {
    const a = make(); a.start(); pending[0].resolve(ok(true)); await flush();
    await tick(ON_RECHECK_MS + 1);
    a.onFocus(); expect(pending).toHaveLength(2);
    pending[1].reject(new TypeError("blip")); await flush();
    expect(a.getSnapshot()).toBe("on");
  });

  it("coming back to the tab re-checks only when the last answer is old enough (adding the key then restarting shows up without a reload)", async () => {
    const a = make(); a.start(); pending[0].resolve(ok(false)); await flush();
    a.onFocus(); expect(pending).toHaveLength(1); // too soon
    await tick(OFF_RECHECK_MS + 1);
    a.onFocus(); expect(pending).toHaveLength(2);
    pending[1].resolve(ok(true)); await flush();
    expect(a.getSnapshot()).toBe("on");
    a.onFocus(); expect(pending).toHaveLength(2); // "on" waits much longer
  });

  it("'Check again' is throttled and never runs two checks at once", async () => {
    const a = make(); a.start(); pending[0].reject(new TypeError("x")); await flush();
    a.recheck(); expect(pending).toHaveLength(1); // inside the minimum gap
    await tick(MANUAL_MIN_GAP_MS + 1);
    // the scheduled retry (2s) and the manual check must share one request
    a.recheck(); a.recheck();
    const n = pending.length;
    expect(n).toBeLessThanOrEqual(2);
  });

  it("notifies subscribers exactly when the status changes", async () => {
    const a = make(); const seen: string[] = [];
    a.subscribe(() => seen.push(a.getSnapshot()));
    a.start(); pending[0].reject(new TypeError("x")); await flush();
    await tick(RETRY_DELAYS_MS[0] + 1); pending[1].resolve(ok(true)); await flush();
    expect(seen).toEqual(["unreachable", "on"]);
  });
});
