import { beforeEach, describe, expect, it, vi } from "vitest";
import { MutationTracker, type MutationSpec } from "./mutation-tracker";

// Transport fixtures only: fetch is scripted, time is manual. No server.
let timers: { fn: () => void; ms: number; live: boolean }[];
let calls: { url: string; init: RequestInit }[];
let script: (() => Promise<Response>)[];
const applied = vi.fn();
const res = (status: number, body: unknown, raw?: string) => () => Promise.resolve(new Response(raw ?? JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const never = () => new Promise<Response>(() => {});
const hungBody = () => Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response);

function make() {
  return new MutationTracker({
    fetch: ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = script.shift();
      return next ? next() : Promise.reject(new Error("no script"));
    }) as unknown as typeof fetch,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => void ((h as { live: boolean }).live = false),
    now: () => 1000,
    onApplied: applied,
  });
}
const spec = (over: Partial<MutationSpec> = {}): MutationSpec => ({ key: "cue-cancel:p1", label: "Cancel “Keynote”", detail: "Speaker withdrew", url: "/api/programs/p1/cancel", body: { eventId: "e1", reason: "Speaker withdrew", version: 5 }, confirms: (j) => (j as { ok?: boolean })?.ok === true, okMessage: "Cancelled", ...over });
const fireDeadline = () => timers.filter((t) => t.live).forEach((t) => (t.live = false, t.fn()));
const tick = () => new Promise((r) => setTimeout(r, 0));
let t: MutationTracker;
beforeEach(() => {
  timers = [];
  calls = [];
  script = [];
  applied.mockReset();
  t = make();
});

describe("MutationTracker", () => {
  it("a confirmed 2xx with the expected body is ok, is no longer tracked, and refreshes the lists", async () => {
    script.push(res(200, { ok: true }));
    expect(await t.run(spec())).toEqual({ kind: "ok", message: "Cancelled" });
    expect(t.getSnapshot()).toEqual([]);
    expect(applied).toHaveBeenCalledTimes(1);
  });
  it("a definite refusal keeps the server's words and is NOT unknown; a new deliberate attempt is then allowed", async () => {
    script.push(res(409, { ok: false, error: "This cue changed since you opened it.", code: "stale" }), res(200, { ok: true }));
    expect(await t.run(spec())).toMatchObject({ kind: "refused", message: "This cue changed since you opened it.", code: "stale" });
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "refused" });
    expect((await t.run(spec())).kind).toBe("ok");
    expect(calls).toHaveLength(2);
  });
  it("a lost reply (the request rejects) is unknown, never 'nothing was changed'", async () => {
    script.push(() => Promise.reject(new TypeError("Failed to fetch")));
    const r = await t.run(spec());
    expect(r.kind).toBe("unknown");
    expect(r.kind === "unknown" && r.message).not.toMatch(/nothing was changed/i);
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "unknown", reason: "network" });
    expect(applied).not.toHaveBeenCalled();
  });
  it("5xx is unknown; a 2xx with an unreadable or different body is unknown (bad-response), not success", async () => {
    script.push(res(502, { ok: false }));
    expect((await t.run(spec())).kind).toBe("unknown");
    t.dismiss(t.getSnapshot()[0].id);
    script.push(res(200, null, "<html>proxy page</html>"));
    expect((await t.run(spec())).kind).toBe("unknown");
    expect(t.getSnapshot()[0]).toMatchObject({ reason: "bad-response" });
    t.dismiss(t.getSnapshot()[0].id);
    script.push(res(200, { ok: false }));
    expect((await t.run(spec())).kind).toBe("unknown");
    expect(applied).not.toHaveBeenCalled();
  });
  it("never arrived (hung headers): after the deadline it is unknown and the caller is released; nothing is resent", async () => {
    script.push(never);
    const p = t.run(spec());
    await tick();
    expect(t.getSnapshot()[0].phase).toBe("pending");
    fireDeadline();
    expect((await p).kind).toBe("unknown");
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "unknown", reason: "timeout" });
    expect(calls).toHaveLength(1);
  });
  it("a hung BODY is covered by the same deadline", async () => {
    script.push(hungBody);
    const p = t.run(spec());
    await tick();
    fireDeadline();
    expect((await p).kind).toBe("unknown");
  });
  it("rapid clicks: a second run for the same key while pending or unknown is blocked and sends nothing", async () => {
    script.push(never);
    const p = t.run(spec());
    await tick();
    expect(await t.run(spec())).toMatchObject({ kind: "blocked" });
    fireDeadline();
    await p;
    expect(await t.run(spec())).toMatchObject({ kind: "blocked" });
    expect(calls).toHaveLength(1);
  });
  it("a different key is independent", async () => {
    script.push(never, res(200, { ok: true }));
    void t.run(spec());
    await tick();
    expect((await t.run(spec({ key: "cue-cancel:p2" }))).kind).toBe("ok");
  });
  it("a definite refusal reports its HTTP status to onRefused, whether it came in time or late (Settings 06 R1: access refusals end the private generation)", async () => {
    const seen: (number | undefined)[] = [];
    script.push(res(403, { ok: false, error: "Access withdrawn" }));
    await t.run(spec({ onRefused: (r) => seen.push(r.status) }));
    let release!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => { release = r; }));
    const run = t.run(spec({ key: "cue-cancel:p2", onRefused: (r) => seen.push(r.status) }));
    await tick(); fireDeadline(); await run;
    release(new Response(JSON.stringify({ ok: false, code: "connector_not_found", error: "x" }), { status: 404, headers: { "Content-Type": "application/json" } }));
    await tick();
    expect(seen).toEqual([403, 404]);
  });
  it("late answer after the deadline settles THIS attempt: confirmed -> done + refresh; refused -> refused, 'nothing was changed' only because the server said so", async () => {
    let finish!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const p = t.run(spec());
    await tick();
    fireDeadline();
    await p;
    finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tick();
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "done" });
    expect(applied).toHaveBeenCalledTimes(1);

    t = make();
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const p2 = t.run(spec());
    await tick();
    fireDeadline();
    await p2;
    finish(new Response(JSON.stringify({ ok: false, error: "This cue changed." }), { status: 409 }));
    await tick();
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "refused" });
  });
  it("late confirmation after the person stopped tracking still refreshes the lists, and adds nothing to the screen", async () => {
    let finish!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const p = t.run(spec());
    await tick();
    fireDeadline();
    await p;
    t.dismiss(t.getSnapshot()[0].id);
    finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tick();
    expect(t.getSnapshot()).toEqual([]);
    expect(applied).toHaveBeenCalledWith(null);
  });
  it("after dispose (page unmounted) a late answer changes and refreshes nothing", async () => {
    let finish!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const p = t.run(spec());
    await tick();
    fireDeadline();
    await p;
    t.dispose();
    finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tick();
    expect(applied).not.toHaveBeenCalled();
  });
  it("the payload is frozen when the attempt starts", async () => {
    script.push(res(200, { ok: true }));
    const s = spec();
    const p = t.run(s);
    (s.body as { reason: string }).reason = "CHANGED AFTER";
    await p;
    expect(JSON.parse(calls[0].init.body as string).reason).toBe("Speaker withdrew");
  });
  it("a read-only check reports what it saw (and a failing check says it still proves nothing); capped", async () => {
    script.push(never);
    const check = vi.fn().mockResolvedValueOnce("The cue now shows as cancelled.").mockRejectedValueOnce(new Error("x")).mockResolvedValue("same");
    const p = t.run(spec({ check }));
    await tick();
    fireDeadline();
    await p;
    const id = t.getSnapshot()[0].id;
    await t.check(id);
    expect(t.getSnapshot()[0]).toMatchObject({ checkNote: "The cue now shows as cancelled.", checksDone: 1 });
    await t.check(id);
    expect(t.getSnapshot()[0].checkNote).toMatch(/still doesn't tell us/);
    for (let i = 0; i < 8; i++) await t.check(id);
    expect(check).toHaveBeenCalledTimes(6);
    expect(calls).toHaveLength(1); // checks never send the mutation again
  });
  it("Strict Mode replay (attach, dispose, attach) leaves the SAME tracker working: a dropped answer becomes unknown and actionable, a success is ok, a refusal is refused", async () => {
    t.attach();
    t.dispose();
    t.attach();
    script.push(() => Promise.reject(new TypeError("Failed to fetch")), res(200, { ok: true }), res(409, { ok: false, error: "stale" }));
    expect((await t.run(spec())).kind).toBe("unknown");
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "unknown", reason: "network" });
    t.dismiss(t.getSnapshot()[0].id);
    expect((await t.run(spec())).kind).toBe("ok");
    expect((await t.run(spec())).kind).toBe("refused");
    expect(t.getSnapshot()[0].phase).toBe("refused");
  });
  it("Strict Mode replay + never-arrived: the deadline still turns it unknown", async () => {
    t.attach();
    t.dispose();
    t.attach();
    script.push(never);
    const p = t.run(spec());
    await tick();
    fireDeadline();
    expect((await p).kind).toBe("unknown");
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "unknown", reason: "timeout" });
  });
  it("a REAL unmount BEFORE the deadline: the answer reaches the caller but publishes nothing, refreshes nothing, notifies nobody", async () => {
    let finish!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const listener = vi.fn();
    t.subscribe(listener);
    const p = t.run(spec());
    await tick();
    listener.mockClear();
    t.dispose();
    finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await p).toMatchObject({ kind: "ok" });
    expect(listener).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
    // and the deadline firing afterwards changes nothing either
    fireDeadline();
    await tick();
    expect(listener).not.toHaveBeenCalled();
  });
  it("a REAL unmount before the deadline with a refusal or a lost reply: also silent", async () => {
    script.push(res(409, { ok: false, error: "stale" }), () => Promise.reject(new TypeError("x")));
    t.dispose();
    expect((await t.run(spec())).kind).toBe("blocked"); // a disposed tracker does not start work
    expect(calls).toHaveLength(0);
  });
  it("a REAL unmount AFTER the deadline: the late answer changes and refreshes nothing", async () => {
    let finish!: (r: Response) => void;
    script.push(() => new Promise<Response>((r) => (finish = r)));
    const p = t.run(spec());
    await tick();
    fireDeadline();
    await p;
    const listener = vi.fn();
    t.subscribe(listener);
    t.dispose();
    finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tick();
    expect(listener).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
  });
  it("501 'not installed on this database' is a definite REFUSAL (nothing was processed), unlike a 500 or 502", async () => {
    script.push(res(501, { ok: false, code: "disabled", error: "Not installed here." }));
    expect(await t.run(spec())).toMatchObject({ kind: "refused", message: "Not installed here.", code: "disabled" });
  });
});
