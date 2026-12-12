import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Production wiring of the per-document singleton (lib/time-reference/use-live-clock.ts)
// with the real browser deps, driven through stubbed globals, plus a source
// audit of every live/local timer consumer. Rendering in a real browser is
// covered separately (see the task's browser evidence).

const root = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

afterEach(async () => {
  const mod = await import("./use-live-clock");
  mod.__resetLiveClockForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubBrowser(serverTime: () => number) {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ serverTime: serverTime() }) }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: "visible" });
  return fetchMock;
}

describe("per-document singleton (production deps)", () => {
  it("every consumer gets the same clock; one burst of GETs to the existing endpoint, no-store", async () => {
    const fetchMock = stubBrowser(() => Date.now() + 90_000);
    const mod = await import("./use-live-clock");
    const a = mod.getLiveClock();
    const b = mod.getLiveClock();
    expect(a).toBe(b);
    const offA = a.subscribe(() => {});
    const offB = b.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    for (const [url, init] of calls) {
      expect(url).toBe("/api/display-engine/time");
      expect(init.cache).toBe("no-store");
      expect(init.method ?? "GET").toBe("GET");
    }
    expect(a.getSnapshot().status).toBe("synced");
    offA();
    offB();
  });
});

describe("source audit: one reference, applied once; Rehearsal stays local", () => {
  const live = [
    "lib/use-clock.ts",
    "lib/display-engine/use-display-timer.ts",
    "app/general/general-display-client.tsx",
  ];
  it("live timer paths read the shared reference and never add a second offset", () => {
    for (const p of live) {
      const src = read(p);
      expect(src, p).toMatch(/useLiveClock/);
      expect(src, p).not.toMatch(/Date\.now\(\)/);
      expect(src, p).not.toMatch(/offsetMs|syncedNow/);
    }
    expect(read("lib/use-countdown.ts")).toMatch(/export function useLiveCountdown[\s\S]*useLiveClock\(\)/);
  });

  it("Console, Remote and the stage clients use the live API; no client samples time on its own", () => {
    expect(read("components/operator/live-details-panel.tsx")).toMatch(/useLiveCountdown\(/);
    expect(read("app/e/[eventId]/remote/page.tsx")).toMatch(/useLiveCountdown\(/);
    for (const c of ["av", "general", "green-room", "presenter", "custom"]) {
      const src = read(`app/${c}/${c}-display-client.tsx`);
      expect(src, c).not.toMatch(/useTimeSync|offsetMs|syncedNow/);
    }
    // The registry heartbeat keeps its latency/resync through the adapter, which exposes no offset.
    const adapter = read("lib/display-engine/use-time-sync.ts");
    expect(adapter).not.toMatch(/offsetMs/);
    expect(adapter).toMatch(/useLiveClock/);
  });

  it("local Rehearsal uses the local-domain countdown and never the live reference", () => {
    const src = read("components/rehearsal/rehearsal-view.tsx");
    expect(src).toMatch(/useLocalCountdown\(/);
    expect(src).not.toMatch(/useLiveCountdown|useLiveClock|use-live-clock|use-time-sync/);
    expect(read("lib/use-countdown.ts")).toMatch(/export function useLocalCountdown[\s\S]*Date\.now\(\)/);
  });

  it("the time endpoint is explicitly uncacheable and still read-only", () => {
    const src = read("app/api/display-engine/time/route.ts");
    expect(src).toMatch(/export async function GET/);
    expect(src).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/);
    expect(src).toMatch(/no-store/);
  });
});

describe("R1 M1: display registration's automatic resync through the production singleton", () => {
  function stubFailing() {
    vi.useFakeTimers();
    const starts: number[] = [];
    const t0 = Date.now();
    const fetchMock = vi.fn(async () => {
      starts.push(Date.now() - t0);
      return { ok: false, status: 503, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: "visible" });
    return starts;
  }
  const bursts = (starts: number[]) => starts.filter((_, i) => i % 5 === 0).map((ms) => Math.round(ms / 1000));

  it("the adapter's resync is the paced automatic request, not the manual Retry", () => {
    const adapter = read("lib/display-engine/use-time-sync.ts");
    expect(adapter).toMatch(/resync: requestLiveClockSync/);
    expect(adapter).not.toMatch(/retryLiveClockSync/);
    // Registration still calls the adapter's resync automatically on mount.
    expect(read("lib/display-engine/use-register-display.ts")).toMatch(/resyncRef\.current\(\)/);
  });

  it("remount + requestLiveClockSync every 12 s while failing gives the same bursts as the untouched store", async () => {
    const TOTAL = 10 * 60_000;
    const mod = await import("./use-live-clock");

    let starts = stubFailing();
    const c1 = mod.getLiveClock();
    const off1 = c1.subscribe(() => {});
    for (let t = 0; t < TOTAL; t += 12_000) await vi.advanceTimersByTimeAsync(12_000);
    off1();
    const baseline = bursts(starts);
    mod.__resetLiveClockForTests();
    vi.unstubAllGlobals();
    vi.useRealTimers();

    starts = stubFailing();
    const c2 = mod.getLiveClock();
    const keepAlive = c2.subscribe(() => {}); // another consumer keeps the document service alive
    let output = c2.subscribe(() => {});
    for (let t = 0; t < TOTAL; t += 12_000) {
      output();
      output = c2.subscribe(() => {}); // the output component remounts
      mod.requestLiveClockSync(); // its registration effect calls resync()
      await vi.advanceTimersByTimeAsync(12_000);
    }
    keepAlive();
    output();
    const remounting = bursts(starts);

    expect(baseline.slice(0, 4)).toEqual([0, 10, 40, 100]);
    expect(remounting).toEqual(baseline);
    expect(remounting.length).toBeGreaterThanOrEqual(7); // ≥ 3 steady-state 120 s gaps compared
  });
});

describe("R1 M2: the disclosure reads one effective health value", () => {
  it("trigger text, accessible name, live status and heading all derive from snapshot.health", () => {
    const src = read("components/operator/clock-health.tsx");
    expect(src).toMatch(/const health = snapshot\.health/);
    expect(src).not.toMatch(/snapshot\.status/);
    expect(src).not.toMatch(/within 0\.1 s/);
  });
});
