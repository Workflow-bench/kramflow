// Whether the optional AI features are switched on for this deployment.
//
// The server answers GET /api/ai/status with { enabled } (true only when the
// server has an Anthropic key; the answer never reveals the key). Every AI
// button on a page reads one shared value from here.
//
// Why this is not a one-line cache any more: the first version cached the
// FIRST answer for the life of the page, including a failure. One dropped
// request (a server restart, a dev reload, a blip) hid every AI entry point
// until the person reloaded, with no sign anything was wrong. Now:
//   - a definite answer (200 with a boolean) is the only thing treated as
//     "the server said so"; anything else (network error, timeout, non-200,
//     unreadable body) is "unreachable", never "off";
//   - unreachable retries a bounded number of times with backoff (2 s, 6 s,
//     15 s) and then stops until the person returns to the tab or asks;
//   - a known "on" survives a later failed check (a blip does not hide
//     working features); "off" is re-checked when the tab regains focus
//     (or becomes visible) and the last check is at least 30 s old. A focus
//     event inside that cooldown does nothing and nothing schedules a later
//     one, so there is NO guarantee that a key added to the server shows up
//     within 30 s: it shows up on the next focus after the cooldown, or when
//     the person presses "Check again" (throttled to one per 2 s);
//   - one request at a time, shared by every caller. The status route makes
//     no provider call and costs nothing, so none of this can bill anyone.

export type AiStatus = "unknown" | "on" | "off" | "unreachable";

export const CHECK_TIMEOUT_MS = 8_000;
export const RETRY_DELAYS_MS = [2_000, 6_000, 15_000];
export const OFF_RECHECK_MS = 30_000;
export const ON_RECHECK_MS = 10 * 60_000;
export const MANUAL_MIN_GAP_MS = 2_000;

export interface AvailabilityDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  now: () => number;
}

export class AiAvailability {
  private status: AiStatus = "unknown";
  private listeners = new Set<() => void>();
  private inflight: Promise<void> | null = null;
  private failures = 0;
  private retryHandle: unknown = null;
  private lastCheckAt = 0;
  private started = false;

  constructor(private deps: AvailabilityDeps) {}

  getSnapshot = (): AiStatus => this.status;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(next: AiStatus) {
    if (next === this.status) return;
    this.status = next;
    for (const l of this.listeners) l();
  }

  /** First subscriber triggers the first check. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.check();
  }

  /** The tab became visible or focused again: re-check if the last answer is stale enough. */
  onFocus(): void {
    const age = this.deps.now() - this.lastCheckAt;
    const stale = this.status === "on" ? age >= ON_RECHECK_MS : age >= OFF_RECHECK_MS;
    if (this.started && stale && !this.inflight) {
      this.failures = 0; // coming back is a fresh start for the retry budget
      void this.check();
    }
  }

  /** A person asked to check again. Throttled so a held button cannot become a storm. */
  recheck(): void {
    if (this.inflight) return;
    if (this.deps.now() - this.lastCheckAt < MANUAL_MIN_GAP_MS) return;
    this.failures = 0;
    void this.check();
  }

  check(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.retryHandle !== null) {
      this.deps.clearTimeout(this.retryHandle);
      this.retryHandle = null;
    }
    this.inflight = this.run().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async run(): Promise<void> {
    this.lastCheckAt = this.deps.now();
    const controller = new AbortController();
    const outcome = await new Promise<boolean | null>((resolve) => {
      const handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve(null);
      }, CHECK_TIMEOUT_MS);
      this.deps
        .fetch("/api/ai/status", { signal: controller.signal, cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) return null;
          const data = (await res.json().catch(() => null)) as { enabled?: unknown } | null;
          return typeof data?.enabled === "boolean" ? data.enabled : null;
        })
        .catch(() => null)
        .then(resolve)
        .finally(() => this.deps.clearTimeout(handle));
    });
    if (outcome === null) return this.failed();
    this.failures = 0;
    this.set(outcome ? "on" : "off");
  }

  private failed() {
    // A working "on" is kept through a failed re-check; anything else is unreachable, not off.
    if (this.status !== "on") this.set("unreachable");
    if (this.failures < RETRY_DELAYS_MS.length) {
      const delay = RETRY_DELAYS_MS[this.failures];
      this.failures += 1;
      this.retryHandle = this.deps.setTimeout(() => {
        this.retryHandle = null;
        void this.check();
      }, delay);
    }
  }
}

export const aiAvailability = new AiAvailability({
  fetch: (...args) => fetch(...args),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
});
