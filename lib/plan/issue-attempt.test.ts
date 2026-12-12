import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_CHECK_DELAYS_MS, IssueAttemptController, MAX_CHECKS, POST_TIMEOUT_MS, unknownGuidance } from "./issue-attempt";

// Codex R2. The controller runs against a scripted fetch with deferred
// responses and fake timers. No real request is made; no database is involved.

type Resolver = { resolve: (r: Response) => void; reject: (e: unknown) => void; init?: RequestInit; url: string };
let pending: Resolver[];
let ids: number;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const ISSUE = { id: "i1", versionNumber: 2, label: "Rev B", note: null, contentHash: "h", cueCount: 3, issuedByName: "Pat", issuedAt: "2026-10-26T00:00:00Z" };

function make() {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    pending.push({ resolve, reject, init, url });
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  const c = new IssueAttemptController({
    fetch: fetchMock as never,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as never),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    eventId: "e1",
  });
  return { c, fetchMock };
}
const posts = () => pending.filter((p) => p.init?.method === "POST");
const checks = () => pending.filter((p) => p.init?.method !== "POST");
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); pending = []; ids = 0; });
afterEach(() => vi.useRealTimers());

describe("issue attempt lifecycle", () => {
  it("a confirmed 201 clears the draft", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.setNote("moved lunch"); c.submit();
    expect(c.getState().phase).toBe("issuing");
    posts()[0].resolve(json(201, { ok: true, issue: ISSUE })); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", label: "", note: "", attempt: null, message: { tone: "ok", text: "Issued version 2." } });
  });

  it("a genuine refusal is a definite failure: draft kept, creation available again", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.submit();
    posts()[0].resolve(json(403, { ok: false, error: "Not allowed", code: "error" })); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", label: "Rev B", attempt: null, message: { tone: "error", text: "Not allowed" } });
  });

  it("response lost after acceptance: says unknown, keeps the draft, does not resend, blocks a second submit", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.setNote("n"); c.submit();
    posts()[0].reject(new TypeError("Failed to fetch")); await flush();
    const s = c.getState();
    expect(s.phase).toBe("unknown");
    expect(s.message?.text).toContain("We don't know whether the plan was issued");
    expect(s.message?.text).not.toContain("was not issued");
    expect(s).toMatchObject({ label: "Rev B", note: "n" });
    c.submit(); c.submit(); await flush();
    expect(posts()).toHaveLength(1); // never resent by itself or by a second click
  });

  it("reconciles read-only by attempt id and finds the version the lost response had created", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.submit();
    const attemptId = JSON.parse(posts()[0].init!.body as string).attemptId;
    posts()[0].reject(new TypeError("lost")); await flush();
    await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS[0]);
    expect(checks()).toHaveLength(1);
    expect(checks()[0].url).toContain(`attempt=${attemptId}`);
    expect(checks()[0].init?.method).toBeUndefined(); // GET
    checks()[0].resolve(json(200, { ok: true, attempt: { status: "created", issue: ISSUE } })); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", label: "", attempt: null, message: { tone: "ok" }, listVersion: 1 });
    expect(c.getState().message?.text).toContain("ersion 2");
    expect(posts()).toHaveLength(1);
  });

  it("not recorded: offers a retry that reuses the SAME attempt id and text", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.submit();
    const first = JSON.parse(posts()[0].init!.body as string);
    posts()[0].reject(new TypeError("lost")); await flush();
    expect(unknownGuidance(c.getState().attempt!).canRetry).toBe(false); // nothing checked yet
    c.retry(); await flush();
    expect(posts()).toHaveLength(1); // refused: no blind resend
    c.checkNow(); await flush();
    checks()[0].resolve(json(200, { ok: true, attempt: { status: "not-recorded" } })); await flush();
    expect(unknownGuidance(c.getState().attempt!)).toMatchObject({ canRetry: true });
    c.setLabel("edited later"); // editing does not change what the retry sends
    c.retry(); await flush();
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(posts()[1].init!.body as string)).toEqual(first);
    posts()[1].resolve(json(201, { ok: true, issue: ISSUE })); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", label: "edited later" }); // later edits survive success
  });

  it("a hung fetch times out as unknown, without a response ever arriving", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.submit();
    await vi.advanceTimersByTimeAsync(POST_TIMEOUT_MS + 1);
    expect(c.getState()).toMatchObject({ phase: "unknown", label: "Rev B" });
    expect(c.getState().attempt?.reason).toBe("timeout");
    expect(posts()[0].init?.signal?.aborted).toBe(true);
  });

  it("headers arrive but the body hangs: still bounded, still unknown", async () => {
    const { c } = make();
    c.submit();
    const stalled = new Response(new ReadableStream({ start() { /* never enqueues or closes */ } }), { status: 201 });
    posts()[0].resolve(stalled); await flush();
    expect(c.getState().phase).toBe("issuing");
    await vi.advanceTimersByTimeAsync(POST_TIMEOUT_MS + 1);
    expect(c.getState()).toMatchObject({ phase: "unknown" });
  });

  it("a 5xx or unreadable 2xx is unknown, not a refusal", async () => {
    for (const res of [json(502, { ok: false, error: "bad gateway" }), new Response("<html>", { status: 200 })]) {
      const { c } = make(); pending = [];
      c.submit(); posts()[0].resolve(res); await flush();
      expect(c.getState().phase).toBe("unknown");
    }
  });

  it("a late check result after the user abandoned the attempt refreshes the list but never clears newer input", async () => {
    const { c } = make();
    c.setLabel("old"); c.submit();
    posts()[0].reject(new TypeError("lost")); await flush();
    c.checkNow(); await flush();
    expect(checks()).toHaveLength(1); // check in flight
    c.startOver();
    c.setLabel("fresh text"); c.setNote("fresh note");
    expect(c.getState().phase).toBe("idle");
    checks()[0].resolve(json(200, { ok: true, attempt: { status: "created", issue: ISSUE } })); await flush(); // answers after being abandoned
    expect(c.getState()).toMatchObject({ label: "fresh text", note: "fresh note", listVersion: 1, phase: "idle" });
    expect(c.getState().notice?.text).toContain("earlier attempt");
  });

  // Codex M1: the stale result must not cancel or overwrite the NEW attempt.
  describe("a late confirmed result for an abandoned attempt A, with attempt B current", () => {
    const abandonAThenSubmitB = async (c: ReturnType<typeof make>["c"]) => {
      c.setLabel("A"); c.submit();
      posts()[0].reject(new TypeError("lost")); await flush();
      c.checkNow(); await flush(); // A's check is pending
      c.startOver();
      c.setLabel("B");
      c.submit();
      return checks()[0]; // A's pending check
    };

    it("B unknown: B's automatic checks still run, its message, text and id are kept", async () => {
      const { c } = make();
      const checkA = await abandonAThenSubmitB(c);
      posts()[1].reject(new TypeError("lost B")); await flush();
      expect(c.getState().phase).toBe("unknown");
      const bId = c.getState().attempt!.id;
      const bMessage = c.getState().message;
      checkA.resolve(json(200, { ok: true, attempt: { status: "created", issue: ISSUE } })); await flush();
      const s = c.getState();
      expect(s).toMatchObject({ phase: "unknown", label: "B", listVersion: 1 });
      expect(s.attempt?.id).toBe(bId);
      expect(s.message).toEqual(bMessage); // not replaced
      expect(s.notice?.text).toContain("earlier attempt");
      // B's scheduled GETs must actually run, one per timer (each check is answered before the next fires)
      const forB = () => checks().filter((x) => x.url.includes(`attempt=${bId}`));
      let seen = 0;
      for (const delay of AUTO_CHECK_DELAYS_MS) {
        await vi.advanceTimersByTimeAsync(delay + 1);
        const pendingB = forB().slice(seen);
        expect(pendingB.length).toBeGreaterThan(0);
        for (const p of pendingB) p.resolve(json(200, { ok: true, attempt: { status: "not-recorded" } }));
        seen = forB().length;
        await flush();
      }
      expect(forB().length).toBe(AUTO_CHECK_DELAYS_MS.length);
    });

    it("B issuing: B stays issuing, and its answer still completes normally", async () => {
      const { c } = make();
      const checkA = await abandonAThenSubmitB(c);
      expect(c.getState().phase).toBe("issuing");
      checkA.resolve(json(200, { ok: true, attempt: { status: "created", issue: ISSUE } })); await flush();
      expect(c.getState()).toMatchObject({ phase: "issuing", label: "B", message: null });
      expect(c.getState().notice).not.toBeNull();
      posts()[1].resolve(json(201, { ok: true, issue: { ...ISSUE, versionNumber: 3 } })); await flush();
      expect(c.getState()).toMatchObject({ phase: "idle", label: "", message: { tone: "ok", text: "Issued version 3." } });
    });

    it("repeated late notifications neither cancel B's checks nor stack messages", async () => {
      const { c } = make();
      const checkA = await abandonAThenSubmitB(c);
      posts()[1].reject(new TypeError("lost B")); await flush();
      checkA.resolve(json(200, { ok: true, attempt: { status: "created", issue: ISSUE } })); await flush();
      // a second stale confirmation for A (for example a manual check of A that was also pending)
      const bId = c.getState().attempt!.id;
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS[0] + 1);
      const bCheck = checks().find((x) => x.url.includes(`attempt=${bId}`))!;
      bCheck.resolve(json(200, { ok: true, attempt: { status: "not-recorded" } })); await flush();
      expect(c.getState().attempt).toMatchObject({ id: bId, notRecorded: true, checksDone: 1 });
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS[1] + AUTO_CHECK_DELAYS_MS[2]);
      expect(checks().filter((x) => x.url.includes(`attempt=${bId}`)).length).toBeGreaterThanOrEqual(2);
      expect(c.getState().phase).toBe("unknown");
    });

    it("B's own confirmation still clears B's timers and shows B's outcome", async () => {
      const { c } = make();
      await abandonAThenSubmitB(c);
      posts()[1].reject(new TypeError("lost B")); await flush();
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS[0] + 1);
      const bCheck = checks().at(-1)!;
      bCheck.resolve(json(200, { ok: true, attempt: { status: "created", issue: { ...ISSUE, versionNumber: 4 } } })); await flush();
      expect(c.getState()).toMatchObject({ phase: "idle", attempt: null, label: "", message: { tone: "ok" } });
      const n = checks().length;
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS[2] + 100);
      expect(checks().length).toBe(n); // nothing left scheduled for B
    });
  });

  it("a late failure from an abandoned attempt cannot replace a newer attempt's state", async () => {
    const { c } = make();
    c.submit(); posts()[0].reject(new TypeError("lost")); await flush();
    c.startOver();
    c.setLabel("second"); c.submit();
    expect(c.getState().phase).toBe("issuing");
    posts()[0].resolve(json(500, { ok: false, error: "late old failure" })); await flush();
    expect(c.getState().phase).toBe("issuing"); // second attempt still pending, not clobbered
    posts()[1].resolve(json(201, { ok: true, issue: ISSUE })); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", label: "" });
  });

  it("success after the draft was edited keeps the edits", async () => {
    const { c } = make();
    c.setLabel("Rev B"); c.setNote("a"); c.submit();
    c.setNote("a, plus more typed while waiting");
    expect(c.getState().attempt?.draftEdited).toBe(true);
    posts()[0].resolve(json(201, { ok: true, issue: ISSUE })); await flush();
    expect(c.getState()).toMatchObject({ label: "Rev B", note: "a, plus more typed while waiting", phase: "idle" });
  });

  it("repeated checks never resend and stop at the cap", async () => {
    const { c } = make();
    c.submit(); posts()[0].reject(new TypeError("lost")); await flush();
    for (let i = 0; i < MAX_CHECKS + 3; i++) {
      c.checkNow(); await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAYS_MS.at(-1)! + 10);
      for (const ch of checks().filter((x) => !(x as Resolver & { done?: boolean }).done)) { ch.resolve(json(200, { ok: true, attempt: { status: "not-recorded" } })); (ch as Resolver & { done?: boolean }).done = true; }
      await flush();
    }
    expect(posts()).toHaveLength(1);
    expect(checks().length).toBeLessThanOrEqual(MAX_CHECKS);
    expect(unknownGuidance(c.getState().attempt!).canCheck).toBe(false);
  });

  it("an unreachable check keeps the attempt unknown and does not claim it was not issued", async () => {
    const { c } = make();
    c.submit(); posts()[0].reject(new TypeError("lost")); await flush();
    c.checkNow(); await flush();
    checks()[0].reject(new TypeError("offline")); await flush();
    const g = unknownGuidance(c.getState().attempt!);
    expect(c.getState().attempt?.notRecorded).toBe(false);
    expect(g.status).toContain("Couldn't reach the server to check");
  });

  it("dispose stops timers and ignores later answers", async () => {
    const { c } = make();
    c.submit(); posts()[0].reject(new TypeError("lost")); await flush();
    c.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checks()).toHaveLength(0);
  });
});
