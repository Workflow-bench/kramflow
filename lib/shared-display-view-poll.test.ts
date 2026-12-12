import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchDisplayViewPolled, fetchDisplayViewPolledSeq, POLL_TIMEOUT_MS, PollFailure } from "./shared-display-view-poll";

// The transport behind both display halves: numbered requests, coalescing by identical query, and a bound on a read that never answers.
type Pending = { resolve: (r: Response) => void; reject: (e: unknown) => void; signal?: AbortSignal | null };
let pending: Pending[];
beforeEach(() => {
  vi.useFakeTimers();
  pending = [];
  vi.stubGlobal("fetch", (_u: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    pending.push({ resolve, reject, signal: init?.signal });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const ok = (i: number, body: unknown) => pending[i].resolve(new Response(JSON.stringify(body)));

describe("numbered display reads", () => {
  it("callers asking for the same query inside the window share one request and one number", async () => {
    const a = fetchDisplayViewPolledSeq("token=t1");
    const b = fetchDisplayViewPolledSeq("token=t1");
    expect(pending).toHaveLength(1);
    ok(0, { ok: true });
    const [x, y] = await Promise.all([a, b]);
    expect(x.seq).toBe(y.seq);
  });
  it("a later request has a higher number even when it answers first", async () => {
    const first = fetchDisplayViewPolledSeq("token=t2");
    vi.advanceTimersByTime(2500);
    const second = fetchDisplayViewPolledSeq("token=t2");
    expect(pending).toHaveLength(2);
    ok(1, { n: 2 });
    const s = await second;
    ok(0, { n: 1 });
    const f = await first;
    expect(s.seq).toBeGreaterThan(f.seq);
  });
  it("a read that never answers is aborted after the timeout and reported as a failure with its own number", async () => {
    const p = fetchDisplayViewPolledSeq("token=t3");
    const caught = p.catch((e) => e);
    vi.advanceTimersByTime(POLL_TIMEOUT_MS + 1);
    const e = await caught;
    expect(e).toBeInstanceOf(PollFailure);
    expect(pending[0].signal?.aborted).toBe(true);
    // the next read is a new request, not the hung one
    const next = fetchDisplayViewPolledSeq("token=t3");
    expect(pending).toHaveLength(2);
    ok(1, { ok: true });
    expect((await next).seq).toBeGreaterThan((e as PollFailure).seq);
  });
  it("a body that is not JSON is a failure too", async () => {
    const p = fetchDisplayViewPolledSeq("token=t4");
    const caught = p.catch((e) => e);
    pending[0].resolve(new Response("<html>"));
    expect(await caught).toBeInstanceOf(PollFailure);
  });
  it("the data-only form still returns the data", async () => {
    const p = fetchDisplayViewPolled("token=t5");
    ok(0, { ok: true, x: 1 });
    expect(await p).toEqual({ ok: true, x: 1 });
  });
});
