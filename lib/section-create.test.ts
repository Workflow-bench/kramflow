import { describe, expect, it } from "vitest";
import { SectionCreateController, SECTION_POST_TIMEOUT_MS, type SectionDeps } from "./section-create";

type Pending = { resolve: (r: Response) => void; reject: (e: unknown) => void; init: RequestInit; url: string };
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function rig() {
  const pending: Pending[] = [];
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  let ids = 0;
  const deps: SectionDeps = {
    eventId: "e1",
    newId: () => U(++ids),
    fetch: ((url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => pending.push({ resolve, reject, init, url }))) as never,
    setTimeout: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.length - 1),
    clearTimeout: (h) => void (timers[h as number] && (timers[h as number].live = false)),
  };
  const c = new SectionCreateController(deps);
  const fire = (ms = SECTION_POST_TIMEOUT_MS) => timers.find((t) => t.live && t.ms === ms)?.fn();
  return { c, pending, fire, ids: () => ids };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const sec = (over: Record<string, unknown> = {}) => ({ id: U(1), sessionId: "s1", label: "Opening", sortOrder: 3, startTime: null, ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));
const draft = { sessionId: "s1", label: " Opening ", startTime: "" };

describe("SectionCreateController", () => {
  it("freezes the trimmed content and a fresh id, sends exactly one POST, and confirms only a matching record", async () => {
    const { c, pending } = rig();
    expect(c.submit(draft)).toEqual({ sent: true });
    expect(pending).toHaveLength(1);
    expect(JSON.parse(pending[0].init.body as string)).toEqual({ eventId: "e1", id: U(1), sessionId: "s1", label: "Opening", startTime: "", allowDuplicateName: false });
    pending[0].resolve(json(201, { ok: true, created: true, section: sec() }));
    await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", attempt: null, created: { section: { id: U(1), sortOrder: 3 }, replayed: false } });
  });
  it("rapid double submit sends once", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    expect(c.submit(draft)).toEqual({ sent: false });
    expect(pending).toHaveLength(1);
  });
  it("two controllers (two operators) creating at once use different ids and both confirm", async () => {
    const a = rig(), b = rig();
    a.c.submit({ ...draft, label: "A" });
    b.c.submit({ ...draft, label: "B" });
    a.pending[0].resolve(json(201, { ok: true, section: sec({ label: "A" }) }));
    b.pending[0].resolve(json(201, { ok: true, section: sec({ label: "B" }) }));
    await flush();
    expect(a.c.getState().created?.section.label).toBe("A");
    expect(b.c.getState().created?.section.label).toBe("B");
  });
  it("invalid input never reaches the network and reports the field", () => {
    const { c, pending } = rig();
    expect(c.submit({ sessionId: "s1", label: "", startTime: "" })).toMatchObject({ sent: false, errors: { label: expect.any(String) } });
    expect(c.submit({ sessionId: "s1", label: "A", startTime: "9:30" })).toMatchObject({ sent: false, errors: { startTime: expect.any(String) } });
    expect(pending).toHaveLength(0);
    expect(c.getState().phase).toBe("idle");
  });
  it("a definite 4xx refusal is rejected (not unknown) and the form can be resubmitted", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    pending[0].resolve(json(409, { ok: false, code: "duplicate-name", error: "This session already has one.", existing: sec() }));
    await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", rejected: { code: "duplicate-name", existing: { id: U(1) } } });
    expect(c.submit({ ...draft, allowDuplicateName: true })).toEqual({ sent: true });
  });
  it("HTTP success without a valid matching record is NOT confirmation", async () => {
    for (const body of [{ ok: true }, { ok: true, section: sec({ id: U(99) }) }, { ok: true, section: sec({ label: "Other" }) }, { ok: true, section: sec({ sessionId: "s2" }) }, { ok: true, section: { id: U(1) } }, "garbage"]) {
      const { c, pending } = rig();
      c.submit(draft);
      pending[0].resolve(typeof body === "string" ? new Response(body, { status: 200 }) : json(201, body));
      await flush();
      expect(c.getState(), JSON.stringify(body)).toMatchObject({ phase: "unknown", created: null, attempt: { why: "bad-response", id: U(1) } });
    }
  });
  it("a 5xx, a network error and a hung request are unknown, keep the same id, and never auto-resend", async () => {
    for (const how of ["500", "net", "hang"] as const) {
      const { c, pending, fire } = rig();
      c.submit(draft);
      if (how === "500") pending[0].resolve(json(500, { ok: false, error: "x" }));
      if (how === "net") pending[0].reject(new TypeError("offline"));
      if (how === "hang") fire();
      await flush();
      expect(c.getState(), how).toMatchObject({ phase: "unknown", attempt: { id: U(1), label: "Opening" } });
      expect(pending, how).toHaveLength(1);
      expect(c.submit(draft), how).toEqual({ sent: false }); // cannot start a different create while unresolved
    }
  });
  it("a body that stalls after headers is unknown too", async () => {
    const { c, pending, fire } = rig();
    c.submit(draft);
    pending[0].resolve({ status: 201, text: () => new Promise(() => {}) } as unknown as Response);
    await flush();
    fire();
    await flush();
    expect(c.getState().phase).toBe("unknown");
  });
  it("check() reads only (GET), confirms a matching stored section, and says so when nothing is stored", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    pending[0].reject(new TypeError("offline"));
    await flush();
    const p1 = c.check();
    expect(pending[1].init.method).toBe("GET");
    expect(pending[1].url).toBe(`/api/partitions?eventId=e1&id=${U(1)}`);
    pending[1].resolve(json(200, { ok: true, section: null }));
    await p1;
    expect(c.getState()).toMatchObject({ phase: "unknown", attempt: { checkedNotFound: true, checking: false } });
    const p2 = c.check();
    pending[2].resolve(json(200, { ok: true, section: sec() }));
    await p2;
    expect(c.getState()).toMatchObject({ phase: "idle", created: { section: { id: U(1) }, replayed: true } });
    expect(pending.filter((p) => p.init.method === "POST")).toHaveLength(1); // no second write
  });
  it("check() does not confirm a record that is not this attempt's, nor an unreadable answer", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    pending[0].reject(new TypeError("x"));
    await flush();
    const p = c.check();
    pending[1].resolve(json(200, { ok: true, section: sec({ label: "Different" }) }));
    await p;
    expect(c.getState()).toMatchObject({ phase: "unknown", created: null });
    const p2 = c.check();
    pending[2].resolve(new Response("<html>", { status: 502 }));
    await p2;
    expect(c.getState().phase).toBe("unknown");
  });
  it("retry() resends the SAME id and frozen content (the server dedups), and only on explicit call", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    pending[0].reject(new TypeError("x"));
    await flush();
    c.retry();
    expect(pending).toHaveLength(2);
    expect(JSON.parse(pending[1].init.body as string)).toEqual(JSON.parse(pending[0].init.body as string));
    pending[1].resolve(json(200, { ok: true, created: false, section: sec() }));
    await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", created: { replayed: true } });
  });
  it("abandon() stops tracking; a late answer is reported as a notice and never changes a newer attempt", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    c.abandon();
    expect(c.getState().phase).toBe("idle");
    c.submit({ ...draft, label: "Second" });
    pending[0].resolve(json(201, { ok: true, section: sec() })); // late answer from attempt 1
    await flush();
    expect(c.getState()).toMatchObject({ phase: "sending", attempt: { label: "Second" }, created: null });
    expect(c.getState().lateNotice).toMatchObject({ section: { id: U(1) } });
  });
  it("results after dispose are ignored; a new activate works again (strict mode)", async () => {
    const { c, pending } = rig();
    c.submit(draft);
    c.dispose();
    pending[0].resolve(json(201, { ok: true, section: sec() }));
    await flush();
    expect(c.getState().created).toBeNull();
    c.activate();
    expect(c.submit(draft).sent).toBe(false); // previous attempt still tracked as sending
  });
});
