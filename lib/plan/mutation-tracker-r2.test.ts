import { describe, expect, it } from "vitest";
import { MutationTracker, type MutationSpec } from "@/lib/plan/mutation-tracker";

// R2-F1: a resend must keep the ORIGINAL attempt's unresolved outcome. Synthetic transport; a client protocol proof, not a real role-revocation or server test.
type Step = "lose" | "drop" | "ok" | { status: number; body?: unknown } | "hang";
function make(steps: Step[]) {
  const log: string[] = [];
  const hung: ((r: Response) => void)[] = [];
  let applied = 0;
  const seen = new Set<string>();
  let n = 0;
  const t = new MutationTracker({
    fetch: (async (_u: string, init: { body?: string }) => {
      const body = init.body ?? "";
      const step = steps[n++] ?? "ok";
      log.push(body);
      const apply = () => { if (!seen.has(body)) { seen.add(body); applied++; } }; // the server recognises an exact repeat: one application per id
      if (step === "drop") throw new TypeError("never arrived");
      if (step === "lose") { apply(); throw new TypeError("lost after commit"); }
      if (step === "hang") return new Promise<Response>((r) => { hung.push((x) => { apply(); r(x); }); });
      if (step === "ok") { apply(); return new Response(JSON.stringify({ ok: true }), { status: 201 }); }
      return new Response(JSON.stringify(step.body ?? { ok: false, error: `HTTP ${step.status}` }), { status: step.status });
    }) as unknown as typeof fetch,
    now: () => 0,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    clearTimeout: (h) => clearTimeout(h as never),
  });
  return { t, log, hung, applied: () => applied };
}
const spec = (id: string, key = "create:task"): MutationSpec => ({ key, label: "Add task", url: "/r", body: { id }, okMessage: "Saved", replayable: true, confirms: (j) => (j as { ok?: boolean })?.ok === true, check: async () => "listed", stopWarning: "a second may be created" });

describe("R2-F1: replay keeps the original unresolved outcome", () => {
  for (const status of [403, 409, 423, 501]) {
    it(`committed-first/lost, resend refused ${status}: the ORIGINAL stays unknown, keeps its identity, check and warning; a fresh create is still blocked; exact replay then settles with ONE application`, async () => {
      const { t, log, applied } = make(["lose", { status }, "ok"]);
      await t.run(spec("A"));
      const original = t.getSnapshot()[0];
      expect((await t.replay(original.id)).kind).toBe("refused");
      const after = t.getSnapshot();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: original.id, phase: "unknown", hasCheck: true, replayable: true, stopWarning: "a second may be created", replaying: false });
      expect(after[0].retryNote).toContain("says nothing about whether the first request was applied");
      expect((await t.run(spec("B"))).kind).toBe("blocked"); // no fresh same-intent create
      expect(log).toEqual(['{"id":"A"}', '{"id":"A"}']);
      expect(applied()).toBe(1);
      await t.check(original.id);
      expect(t.getSnapshot()[0].checkNote).toBe("listed");
      expect((await t.replay(original.id)).kind).toBe("ok"); // permission returned: the exact replay is recognised
      expect(t.getSnapshot()).toHaveLength(0);
      expect(applied()).toBe(1); // zero duplicate applications
      expect(log).toEqual(['{"id":"A"}', '{"id":"A"}', '{"id":"A"}']);
    });
  }
  it("a 5xx or lost answer on the resend is also about the resend only", async () => {
    const { t } = make(["lose", { status: 503 }, "lose"]);
    await t.run(spec("A"));
    const id = t.getSnapshot()[0].id;
    expect((await t.replay(id)).kind).toBe("unknown");
    expect(t.getSnapshot()[0].phase).toBe("unknown");
    expect((await t.replay(id)).kind).toBe("unknown");
    expect(t.getSnapshot()[0]).toMatchObject({ phase: "unknown", replaying: false });
  });
  it("only an explicit warned stop frees the intent; then a new create is a new request", async () => {
    const { t } = make(["lose", { status: 403 }]);
    await t.run(spec("A"));
    const id = t.getSnapshot()[0].id;
    await t.replay(id);
    expect(t.getSnapshot()[0].stopWarning).toBeTruthy();
    t.dismiss(id);
    expect((await t.run(spec("B"))).kind).toBe("ok");
  });
  it("never-arrived first: still unknown after a refused resend (no claim either way); a later exact resend creates exactly one record", async () => {
    const { t, applied } = make(["drop", { status: 403 }, "ok"]);
    await t.run(spec("A"));
    const id = t.getSnapshot()[0].id;
    await t.replay(id);
    expect(t.getSnapshot()[0].phase).toBe("unknown");
    expect(applied()).toBe(0);
    expect((await t.replay(id)).kind).toBe("ok");
    expect(applied()).toBe(1);
  });
  it("independent intents are untouched: another key's attempt and a refused unrelated record keep their own state", async () => {
    const { t } = make(["lose", { status: 403 }, { status: 400, body: { ok: false, error: "bad", errors: { title: "needs a title" } } }]);
    await t.run(spec("A", "create:task"));
    const idA = t.getSnapshot()[0].id;
    expect((await t.run(spec("X", "create:comment"))).kind).toBe("refused"); // unrelated intent: its own refusal
    await t.replay(idA);
    const snap = t.getSnapshot();
    expect(snap.find((a) => a.key === "create:task")).toMatchObject({ phase: "unknown" });
    expect(snap.find((a) => a.key === "create:comment")).toMatchObject({ phase: "refused" });
  });
  it("a late first answer: confirmation settles the one attempt; a late first REFUSAL after a resend does not free the intent", async () => {
    const { t, hung } = make(["hang", { status: 403 }]);
    const run = t.run(spec("A"));
    expect((await run).kind).toBe("unknown"); // deadline (5 ms here)
    const id = t.getSnapshot()[0].id;
    await t.replay(id); // refused
    hung[0](new Response(JSON.stringify({ ok: false, error: "forbidden" }), { status: 403 })); // the FIRST request is finally refused, late
    await new Promise((r) => setTimeout(r, 20));
    expect(t.getSnapshot()[0].phase).toBe("unknown"); // a resend happened: not known that nothing applied
    expect(t.getSnapshot()[0].retryNote).toContain("still not known");
    expect((await t.run(spec("B"))).kind).toBe("blocked");
  });
  it("a late first CONFIRMATION settles the attempt once and a later resend answer cannot settle anything else", async () => {
    const { t, hung } = make(["hang", "hang"]);
    await t.run(spec("A"));
    const id = t.getSnapshot()[0].id;
    const rp = t.replay(id);
    await new Promise((r) => setTimeout(r, 20));
    hung[0](new Response(JSON.stringify({ ok: true }), { status: 201 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(t.getSnapshot()[0].phase).toBe("done");
    hung[1](new Response(JSON.stringify({ ok: false, error: "dup" }), { status: 409 }));
    await rp;
    await new Promise((r) => setTimeout(r, 20));
    expect(t.getSnapshot()[0].phase).toBe("done");
  });
  it("frozen identity: the resend sends the same bytes; a different body under the same intent is a different, blocked request", async () => {
    const { t, log } = make(["lose", { status: 409, body: { ok: false, code: "id_conflict", error: "That id was already used for something different." } }]);
    await t.run(spec("A"));
    const id = t.getSnapshot()[0].id;
    expect((await t.replay(id)).kind).toBe("refused");
    expect(log[1]).toBe(log[0]);
    expect(t.getSnapshot()[0].phase).toBe("unknown"); // a collision does not declare the first outcome known
    expect((await t.run(spec("A2"))).kind).toBe("blocked");
  });
});
