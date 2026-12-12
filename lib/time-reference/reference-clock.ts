// One server-time reference per browser document (KF-003 / inventory KF-101).
//
// Math: a sample sends a GET to the existing read-only time endpoint and
// measures the round trip on a MONOTONIC clock (performance.now), so a wall
// clock change mid-request can't distort it. With Cristian's estimate, the
// server's epoch time at the moment the response is read is
//     serverAtReceipt ≈ serverTime + rtt / 2
// (rtt/2 is an estimate of the one-way delay, not an error bound). Of a
// burst, the lowest-RTT valid sample becomes the anchor { serverMs, mono }.
// From then on
//     now() = anchor.serverMs + (monoNow() − anchor.mono)
// i.e. it advances on the monotonic clock only, so changing the device's
// wall clock after a sample can't move it. Before the first accepted sample
// there is no server reference: now() is the device wall clock and the
// status says "unsynchronized" — never "synced".
//
// This module is framework-free; every clock, timer and fetch is injected
// so tests can drive wall time, monotonic time and responses independently.

export const SAMPLE_COUNT = 5;
/** Bound for one sample: headers AND body. A stalled body can't block syncing. */
export const SAMPLE_TIMEOUT_MS = 4_000;
/** Existing cadence: refresh every five minutes after a success. */
export const RESYNC_INTERVAL_MS = 5 * 60_000;
/** Without an accepted sample for this long, the reference is "stale". */
export const STALE_AFTER_MS = 6 * 60_000;
/** Retry delays after a failed burst (then stays at the last value). */
export const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000];
export const TICK_MS = 1_000;
/** Wall-vs-reference drift beyond this means the device clock was changed. */
export const WALL_CHANGE_MS = 2_000;
/** Between ticks, wall time running ahead of monotonic time by this much suggests suspend (or a forward wall change). */
export const DISCONTINUITY_MS = 5_000;
/** Returning to the page after this long (since the last success) triggers a resync. */
export const RESUME_RESYNC_AFTER_MS = 60_000;
/** Accepted serverTime must be a credible epoch (2020-01-01 … 2100-01-01). */
const MIN_EPOCH = Date.UTC(2020, 0, 1);
const MAX_EPOCH = Date.UTC(2100, 0, 1);

export interface TimeResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface ClockDeps {
  wallNow(): number;
  monoNow(): number;
  fetchTime(signal: AbortSignal): Promise<TimeResponse>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export type ClockStatus = "unsynchronized" | "synced" | "stale";

/**
 * The one effective interpretation every UI label uses (KF-003 R1):
 *   unsynchronized — no accepted sample yet; device clock in use
 *   uncertain      — a reference exists, but a wall/monotonic discontinuity
 *                    or a wall change since it was taken means it may be off
 *                    (e.g. the device slept); cleared only by a new success
 *   stale          — a reference exists but is older than STALE_AFTER_MS
 *   synced         — a recent, undisturbed reference
 */
export type ClockHealth = "unsynchronized" | "uncertain" | "stale" | "synced";

/** Who asked for a burst. Only "manual" (a person pressing Retry) bypasses pacing. */
export type SyncReason = "initial" | "scheduled" | "retry" | "manual" | "resume" | "online" | "discontinuity" | "request";

export interface ClockSnapshot {
  /** Best estimate of server epoch ms (device wall time while unsynchronized). */
  nowMs: number;
  /** Age-only status (kept for compatibility); UI must use `health`. */
  status: ClockStatus;
  /** Effective health for every label, accessible name and announcement. */
  health: ClockHealth;
  /** A sampling burst is in flight. */
  syncing: boolean;
  /** While failing and idle: ms until the next automatic check; otherwise null. */
  retryInMs: number | null;
  /** Monotonic ms since the last accepted sample; null before the first. */
  ageMs: number | null;
  /** Device wall clock minus server time at the last sample (positive = device ahead). */
  deviceOffsetMs: number | null;
  /** False once the device's wall clock is seen to change after that sample. */
  deviceOffsetCurrent: boolean;
  /** Round trip of the accepted sample (one-way delay is estimated as half). */
  rttMs: number | null;
  /** Why the last burst failed, if it did. */
  lastFailure: string | null;
  /** A wall/monotonic discontinuity (suspend, or wall clock change) was seen since the last sample. */
  discontinuity: boolean;
}

interface Anchor {
  serverMs: number;
  mono: number;
  rttMs: number;
  /** wall − server at the sample. */
  skewMs: number;
}

export type SampleResult = { ok: true; serverAtReceipt: number; monoAtReceipt: number; wallAtReceipt: number; rttMs: number } | { ok: false; reason: string };

export function validateServerTime(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>).serverTime;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < MIN_EPOCH || value > MAX_EPOCH) return null;
  return value;
}

/**
 * One bounded sample. Never throws; never waits longer than SAMPLE_TIMEOUT_MS.
 * Cancelling `outer` settles it at once and clears its deadline, even if the
 * response body ignores the abort and never settles.
 */
export async function takeSample(deps: ClockDeps, outer?: AbortSignal): Promise<SampleResult> {
  if (outer?.aborted) return { ok: false, reason: "aborted" };
  const controller = new AbortController();
  let settleCancelled: (r: SampleResult) => void = () => {};
  const cancelled = new Promise<SampleResult>((resolve) => (settleCancelled = resolve));
  let timer: unknown;
  const onOuterAbort = () => {
    // Synchronously: the deadline goes now, not after the race settles.
    deps.clearTimeout(timer);
    controller.abort();
    settleCancelled({ ok: false, reason: "aborted" });
  };
  outer?.addEventListener("abort", onOuterAbort);
  const timeout = new Promise<SampleResult>((resolve) => {
    timer = deps.setTimeout(() => {
      controller.abort();
      resolve({ ok: false, reason: "timeout" });
    }, SAMPLE_TIMEOUT_MS);
  });
  const attempt = (async (): Promise<SampleResult> => {
    const t0 = deps.monoNow();
    try {
      const res = await deps.fetchTime(controller.signal);
      if (!res.ok) return { ok: false, reason: `http ${res.status}` };
      const body = await res.json();
      const t1 = deps.monoNow();
      const serverTime = validateServerTime(body);
      if (serverTime === null) return { ok: false, reason: "invalid response" };
      const rttMs = Math.max(0, t1 - t0);
      return { ok: true, serverAtReceipt: serverTime + rttMs / 2, monoAtReceipt: t1, wallAtReceipt: deps.wallNow(), rttMs };
    } catch {
      return { ok: false, reason: controller.signal.aborted ? "aborted" : "network error" };
    }
  })();
  try {
    return await Promise.race([attempt, timeout, cancelled]);
  } finally {
    deps.clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

export class ReferenceClock {
  private anchor: Anchor | null = null;
  private generation = 0;
  private inFlight: { generation: number; controller: AbortController } | null = null;
  private lastFailure: string | null = null;
  private failures = 0;
  private discontinuity = false;
  private wallChanged = false;
  private lastSuccessDoneMono: number | null = null;
  /** When the last burst (success or failure) finished, monotonic ms. */
  private lastBurstDoneMono: number | null = null;
  private listeners = new Set<() => void>();
  private tickTimer: unknown = null;
  private scheduleTimer: unknown = null;
  private lastTick: { wall: number; mono: number } | null = null;
  private snapshot: ClockSnapshot;
  private running = false;

  constructor(private readonly deps: ClockDeps) {
    this.snapshot = this.compute();
  }

  /** Server-time estimate (epoch ms), advancing monotonically after a sample. */
  now(): number {
    return this.anchor ? this.anchor.serverMs + (this.deps.monoNow() - this.anchor.mono) : this.deps.wallNow();
  }

  getSnapshot = (): ClockSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  /**
   * Request a sampling burst. Deduplicated while one is in flight. This is
   * the single pacing boundary: every automatic reason obeys the current
   * failure backoff here, so no caller (page events, remounts, the display
   * registration adapter) can restart bursts early. Only "manual" — a person
   * pressing Retry — bypasses it. "scheduled"/"retry" come from this clock's
   * own timer, which is already set to the cadence/backoff.
   */
  sync(reason: SyncReason = "manual") {
    if (!this.running || this.inFlight) return;
    if (reason !== "manual" && reason !== "scheduled" && reason !== "retry") {
      if (this.backoffRemaining() > 0) return;
      // A consumer asking for time (e.g. display registration on mount)
      // doesn't need a burst when the subscription already holds a recent,
      // undisturbed reference.
      if (reason === "request" && this.anchor && !this.discontinuity && !this.wallChanged && this.successAge() < RESUME_RESYNC_AFTER_MS) return;
    }
    this.clearSchedule();
    const generation = ++this.generation;
    const controller = new AbortController();
    this.inFlight = { generation, controller };
    this.refresh();
    void this.runBurst(generation, controller);
  }

  /** Page became visible again / network came back. */
  resume(kind: "resume" | "online") {
    if (!this.running) return;
    this.tick(); // recompute immediately from reference time
    // sync() enforces the failure backoff (visibility/online can fire
    // repeatedly, e.g. in a background pane).
    if (this.successAge() >= RESUME_RESYNC_AFTER_MS || this.snapshot.health !== "synced") this.sync(kind);
  }

  private successAge(): number {
    return this.lastSuccessDoneMono === null ? Infinity : this.deps.monoNow() - this.lastSuccessDoneMono;
  }

  /** Ms left before another automatic burst is allowed after failures (0 when not failing). */
  private backoffRemaining(): number {
    if (this.failures === 0 || this.lastBurstDoneMono === null) return 0;
    const delay = RETRY_DELAYS_MS[Math.min(this.failures - 1, RETRY_DELAYS_MS.length - 1)];
    return Math.max(0, delay - (this.deps.monoNow() - this.lastBurstDoneMono));
  }

  dispose() {
    this.stop();
    this.listeners.clear();
  }

  private start() {
    this.running = true;
    this.lastTick = { wall: this.deps.wallNow(), mono: this.deps.monoNow() };
    this.tickTimer = this.deps.setTimeout(this.onTick, TICK_MS);
    const age = this.lastSuccessDoneMono === null ? Infinity : this.deps.monoNow() - this.lastSuccessDoneMono;
    const wait = this.backoffRemaining();
    // A re-subscribe while failing waits out the current backoff instead of
    // starting a fresh burst (a remount must not reset the retry pacing).
    if (wait > 0) this.schedule(wait);
    else if (!this.anchor || age >= RESYNC_INTERVAL_MS) this.sync(this.anchor ? "scheduled" : "initial");
    else this.schedule(RESYNC_INTERVAL_MS - age);
    this.refresh();
  }

  private stop() {
    this.running = false;
    if (this.tickTimer !== null) this.deps.clearTimeout(this.tickTimer);
    this.tickTimer = null;
    this.clearSchedule();
    if (this.inFlight) {
      this.inFlight.controller.abort();
      this.inFlight = null;
    }
    // Invalidate any burst still unwinding, so a quick remount can't apply
    // (or count as a failure) a result from before it.
    this.generation++;
  }

  private onTick = () => {
    if (!this.running) return;
    this.tick();
    this.tickTimer = this.deps.setTimeout(this.onTick, TICK_MS);
  };

  private tick() {
    const wall = this.deps.wallNow();
    const mono = this.deps.monoNow();
    if (this.lastTick) {
      const gap = wall - this.lastTick.wall - (mono - this.lastTick.mono);
      if (Math.abs(gap) > DISCONTINUITY_MS && this.anchor) this.discontinuity = true;
    }
    this.lastTick = { wall, mono };
    if (this.anchor) {
      const skewNow = wall - this.now();
      if (Math.abs(skewNow - this.anchor.skewMs) > WALL_CHANGE_MS) this.wallChanged = true;
    }
    this.refresh();
    if ((this.discontinuity || this.wallChanged) && !this.inFlight && this.failures === 0) this.sync("discontinuity");
  }

  private async runBurst(generation: number, controller: AbortController) {
    let best: Extract<SampleResult, { ok: true }> | null = null;
    let lastReason = "no response";
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      if (controller.signal.aborted) break;
      const sample = await takeSample(this.deps, controller.signal);
      if (generation !== this.generation || !this.running) return; // superseded or stopped
      if (sample.ok) {
        if (!best || sample.rttMs < best.rttMs) best = sample;
      } else {
        lastReason = sample.reason;
      }
    }
    if (generation !== this.generation || !this.running) return;
    this.inFlight = null;
    this.lastBurstDoneMono = this.deps.monoNow();
    if (best) {
      // Re-express the receipt-time estimate at its own monotonic moment.
      this.anchor = {
        serverMs: best.serverAtReceipt,
        mono: best.monoAtReceipt,
        rttMs: best.rttMs,
        skewMs: best.wallAtReceipt - best.serverAtReceipt,
      };
      this.lastSuccessDoneMono = this.deps.monoNow();
      this.failures = 0;
      this.lastFailure = null;
      this.discontinuity = false;
      this.wallChanged = false;
      this.lastTick = { wall: this.deps.wallNow(), mono: this.deps.monoNow() };
      this.schedule(RESYNC_INTERVAL_MS);
    } else {
      this.failures += 1;
      this.lastFailure = lastReason;
      this.schedule(RETRY_DELAYS_MS[Math.min(this.failures - 1, RETRY_DELAYS_MS.length - 1)]);
    }
    this.refresh();
  }

  private schedule(ms: number) {
    this.clearSchedule();
    this.scheduleTimer = this.deps.setTimeout(() => {
      this.scheduleTimer = null;
      this.sync(this.failures > 0 ? "retry" : "scheduled");
    }, Math.max(0, ms));
  }

  private clearSchedule() {
    if (this.scheduleTimer !== null) this.deps.clearTimeout(this.scheduleTimer);
    this.scheduleTimer = null;
  }

  private compute(): ClockSnapshot {
    const ageMs = this.lastSuccessDoneMono === null ? null : this.deps.monoNow() - this.lastSuccessDoneMono;
    const status: ClockStatus = !this.anchor ? "unsynchronized" : ageMs !== null && ageMs > STALE_AFTER_MS ? "stale" : "synced";
    const health: ClockHealth =
      status === "unsynchronized" ? "unsynchronized" : this.discontinuity || this.wallChanged ? "uncertain" : status;
    const syncing = this.inFlight !== null;
    return {
      nowMs: this.now(),
      status,
      health,
      syncing,
      retryInMs: !syncing && this.failures > 0 && this.running ? this.backoffRemaining() : null,
      ageMs,
      deviceOffsetMs: this.anchor ? this.anchor.skewMs : null,
      deviceOffsetCurrent: this.anchor !== null && !this.wallChanged,
      rttMs: this.anchor ? this.anchor.rttMs : null,
      lastFailure: this.lastFailure,
      discontinuity: this.discontinuity,
    };
  }

  private refresh() {
    this.snapshot = this.compute();
    this.listeners.forEach((l) => l());
  }
}
