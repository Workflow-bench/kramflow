import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkApplyController, loadedAtText, classify, PATCH_TIMEOUT_MS, RELOAD_TIMEOUT_MS, sentOutcome, type BulkDeps, type ReloadOutcome } from "./bulk-apply";

// Codex M2. Deferred PATCH and reload answers, fake timers, no network.
type Patch = { resolve: (v: { status: number; ok: boolean; bodyOk: boolean }) => void; reject: (e: unknown) => void; signal: AbortSignal; body: unknown };
type Reload = { sessionId: string; resolve: (o: ReloadOutcome) => void; reject: (e: unknown) => void };
let patches: Patch[];
let reloads: Reload[];
let applied: string[];
let abandoned: string[];

function make() {
  const deps: BulkDeps = {
    patch: (body, signal) => new Promise((resolve, reject) => { patches.push({ resolve, reject, signal, body }); signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); }),
    reload: (sessionId) => new Promise((resolve, reject) => { reloads.push({ sessionId, resolve, reject }); }),
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as never),
    onApplied: (op) => applied.push(op.label),
    onAbandoned: (t) => abandoned.push(t),
  };
  return new BulkApplyController(deps);
}
const flush = () => vi.advanceTimersByTimeAsync(0);
const OK = { status: 200, ok: true, bodyOk: true };
const run = (c: BulkApplyController, session = "s1", ids = ["a", "b"]) => c.run(session, { ids }, ids, `${ids.length} cues updated`);

beforeEach(() => { vi.useFakeTimers(); patches = []; reloads = []; applied = []; abandoned = []; });
afterEach(() => vi.useRealTimers());

describe("classifying the answer", () => {
  it("only a readable success is applied; a 4xx refusal is definite; everything else is unknown", () => {
    expect(classify(OK)).toBe("applied");
    expect(classify({ status: 403, ok: false, bodyOk: true })).toBe("rejected");
    expect(classify({ status: 400, ok: false, bodyOk: false })).toBe("rejected");
    expect(classify({ status: 500, ok: false, bodyOk: true })).toBe("unknown");
    expect(classify({ status: 200, ok: true, bodyOk: false })).toBe("unknown"); // 200 with an error body
    expect(classify({ status: 0, ok: false, bodyOk: false })).toBe("unknown");
  });
});

describe("bulk apply lifecycle", () => {
  it("success: applied once, callback fired, a normal read-only refresh follows and nothing waits on it", async () => {
    const c = make();
    void run(c);
    expect(c.getState().phase).toBe("applying");
    patches[0].resolve(OK); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", op: null });
    expect(applied).toEqual(["2 cues updated"]);
    expect(reloads).toHaveLength(1);
  });

  it("a definite 4xx refusal leaves rows trusted: idle, Apply still allowed, no reconciliation", async () => {
    const c = make();
    void run(c);
    patches[0].resolve({ status: 403, ok: false, bodyOk: true }); await flush();
    expect(c.getState().phase).toBe("idle");
    expect(c.canApply()).toBe(true);
    expect(reloads).toHaveLength(0);
    expect(c.getState().message?.text).toContain("refused");
  });

  it.each([
    ["network error", (p: Patch) => p.reject(new TypeError("lost"))],
    ["5xx", (p: Patch) => p.resolve({ status: 502, ok: false, bodyOk: false })],
    ["unreadable 200", (p: Patch) => p.resolve({ status: 200, ok: true, bodyOk: false })],
  ])("%s: unresolved, reconciles read-only with Apply OFF, never resends", async (_n, fail) => {
    const c = make();
    void run(c);
    fail(patches[0]); await flush();
    expect(c.getState().phase).toBe("reconciling");
    expect(c.canApply()).toBe(false);
    expect(c.getState().message?.text).toContain("don't know whether");
    expect(reloads).toHaveLength(1);
    expect(reloads[0].sessionId).toBe("s1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(patches).toHaveLength(1);
  });

  it("a hung PATCH is aborted at its deadline and treated as unknown", async () => {
    const c = make();
    void run(c);
    await vi.advanceTimersByTimeAsync(PATCH_TIMEOUT_MS + 1);
    expect(patches[0].signal.aborted).toBe(true);
    expect(c.getState().phase).toBe("reconciling");
  });

  it("reload ok: refreshed, Apply allowed again against fresh rows", async () => {
    const c = make();
    void run(c);
    patches[0].reject(new TypeError("lost")); await flush();
    reloads[0].resolve("ok"); await flush();
    expect(c.getState().phase).toBe("refreshed");
    expect(c.canApply()).toBe(true);
  });

  it("rejected reload: refresh-failed, Apply OFF; a read-only retry that succeeds later recovers", async () => {
    const c = make();
    void run(c);
    patches[0].reject(new TypeError("lost")); await flush();
    reloads[0].resolve("failed"); await flush();
    expect(c.getState().phase).toBe("refresh-failed");
    expect(c.canApply()).toBe(false);
    c.retryReload(); await flush();
    expect(c.getState()).toMatchObject({ phase: "reconciling", reloadChecks: 2 });
    reloads[1].resolve("ok"); await flush();
    expect(c.getState().phase).toBe("refreshed");
    expect(c.canApply()).toBe(true);
    expect(patches).toHaveLength(1); // still no resend
  });

  it("a thrown reload and a hung reload both end in refresh-failed", async () => {
    const a = make(); void run(a); patches[0].reject(new TypeError("x")); await flush(); reloads[0].reject(new Error("boom")); await flush();
    expect(a.getState().phase).toBe("refresh-failed");
    const b = make(); void run(b, "s1", ["z"]); patches[1].reject(new TypeError("x")); await flush();
    await vi.advanceTimersByTimeAsync(RELOAD_TIMEOUT_MS + 1);
    expect(b.getState().phase).toBe("refresh-failed");
    expect(b.canApply()).toBe(false);
  });

  it("retry is only offered from refresh-failed and is read-only", async () => {
    const c = make();
    void run(c);
    c.retryReload(); await flush();
    expect(reloads).toHaveLength(0); // still applying: nothing happens
    patches[0].reject(new TypeError("lost")); await flush();
    c.retryReload(); await flush();
    expect(reloads).toHaveLength(1); // reconciling already: no second concurrent reload
  });

  it("cancel during reconciliation ignores the late reload and the late PATCH answer", async () => {
    const c = make();
    void run(c);
    c.cancel(); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", op: null });
    expect(abandoned[0]).toContain("not resent");
    patches[0].resolve(OK); await flush(); // answers after cancellation
    expect(applied).toEqual([]);
    expect(c.getState().phase).toBe("idle");
    // reconciliation of a cancelled op
    const d = make();
    void run(d); patches[1].reject(new TypeError("x")); await flush();
    d.cancel();
    reloads.at(-1)!.resolve("ok"); await flush();
    expect(d.getState().phase).toBe("idle");
  });

  it("a newer operation is not overwritten by an older operation's late reload", async () => {
    const c = make();
    void run(c, "s1", ["a"]); patches[0].reject(new TypeError("x")); await flush(); // op1 reconciling, reload pending
    c.cancel(); await flush();
    void run(c, "s1", ["b"]); // user starts a newer operation
    expect(c.getState()).toMatchObject({ phase: "applying", op: { sentIds: ["b"] } });
    reloads[0].resolve("failed"); await flush(); // op1's reload answers late
    expect(c.getState()).toMatchObject({ phase: "applying", op: { sentIds: ["b"] } });
    patches[1].resolve(OK); await flush();
    expect(applied).toEqual(["1 cues updated"]);
    expect(c.getState().phase).toBe("idle");
  });

  it("after a refreshed state a new apply replaces it, and the earlier reload cannot flip it back", async () => {
    const c = make();
    void run(c, "s1", ["a"]); patches[0].reject(new TypeError("x")); await flush();
    reloads[0].resolve("ok"); await flush();
    expect(c.getState().phase).toBe("refreshed");
    void run(c, "s1", ["b"]);
    expect(c.getState().phase).toBe("applying");
    patches[1].reject(new TypeError("y")); await flush();
    expect(c.getState().phase).toBe("reconciling");
    expect(reloads).toHaveLength(2);
    reloads[1].resolve("ok"); await flush();
    expect(c.getState()).toMatchObject({ phase: "refreshed", op: { sentIds: ["b"] } });
  });

  it("navigating to another session drops the operation, and its late answers cannot touch the new view", async () => {
    const c = make();
    void run(c, "s1");
    c.sessionChanged("s2"); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", op: null });
    patches[0].resolve(OK); await flush();
    expect(applied).toEqual([]);
    expect(reloads).toHaveLength(0); // no reload of s1 hijacking s2
    c.sessionChanged("s2"); // unrelated session: harmless
  });

  it("the reload is for the operation's own session", async () => {
    const c = make();
    void run(c, "sessionX");
    patches[0].reject(new TypeError("x")); await flush();
    expect(reloads[0].sessionId).toBe("sessionX");
  });

  it("a stale reload result (another load superseded it) is not treated as fresh", async () => {
    const c = make();
    void run(c); patches[0].reject(new TypeError("x")); await flush();
    reloads[0].resolve("stale"); await flush();
    expect(c.getState().phase).toBe("refresh-failed");
    expect(c.canApply()).toBe(false);
  });

  it("no operation without ids, and no second operation while one is unresolved", async () => {
    const c = make();
    await c.run("s1", {}, [], "none");
    expect(patches).toHaveLength(0);
    void run(c); patches[0].reject(new TypeError("x")); await flush();
    void run(c, "s1", ["q"]); await flush();
    expect(patches).toHaveLength(1);
  });
});

describe("recovery wording helpers", () => {
  it("counts how many sent cues already have the new value after a reload", () => {
    expect(sentOutcome(["a", "b", "c", "d"], new Set(["c", "d", "zzz"]))).toEqual({ alreadyApplied: 2, stillDiffer: 2, total: 4 });
    expect(sentOutcome(["a"], new Set())).toEqual({ alreadyApplied: 1, stillDiffer: 0, total: 1 });
  });
  it("marks when the last-good rows were loaded, as a fixed time rather than a ticking age", () => {
    expect(loadedAtText(null)).toBe("an unknown time");
    const t = Date.UTC(2026, 9, 25, 18, 45, 2);
    expect(loadedAtText(t)).toBe(new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }));
    expect(loadedAtText(t)).toMatch(/\d/);
  });
});
