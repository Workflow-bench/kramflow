import { beforeEach, describe, expect, it } from "vitest";
import { outcomeKind, recentOutcomes, recordOutcome, resetOutcomesForTests } from "@/lib/support/outcome-log";
import { buildDiagnostics } from "@/lib/support/diagnostics";
import { MutationTracker } from "@/lib/plan/mutation-tracker";

beforeEach(() => resetOutcomesForTests());
describe("support outcome log (KF-267)", () => {
  it("keeps only the class of command, the outcome and a refusal code; ids, labels and payloads never enter", () => {
    expect(outcomeKind("session:123e4567-e89b-42d3-a456-426614174000:archive")).toBe("session.id.archive");
    recordOutcome({ key: "cue:123e4567-e89b-42d3-a456-426614174000:cancel", outcome: "rejected", code: "locked / secret=abc" });
    const e = recentOutcomes()[0];
    expect(e).toMatchObject({ kind: "cue.id.cancel", outcome: "rejected", code: "locked__secret_abc".replace(/_/g, "") });
    expect(JSON.stringify(e)).not.toMatch(/123e4567|secret=/);
  });
  it("is bounded to 30", () => { for (let i = 0; i < 45; i++) recordOutcome({ key: "create:task", outcome: "confirmed" }); expect(recentOutcomes()).toHaveLength(30); });
  it("the tracker feeds it: confirmed, rejected (with code) and unknown, from the real lifecycle", async () => {
    const answers: Response[] = [new Response(JSON.stringify({ ok: true }), { status: 200 }), new Response(JSON.stringify({ ok: false, code: "conflict", error: "x" }), { status: 409 })];
    const t = new MutationTracker({ fetch: (async () => { const a = answers.shift(); if (!a) throw new TypeError("lost"); return a; }) as unknown as typeof fetch, now: () => 0, setTimeout: (f, m) => setTimeout(f, Math.min(m, 5)), clearTimeout: (h) => clearTimeout(h as never), onOutcome: recordOutcome });
    const spec = (k: string) => ({ key: k, label: "SECRET LABEL Keynote", url: "/x", body: { note: "private note" }, okMessage: "ok", confirms: (j: unknown) => (j as { ok?: boolean })?.ok === true });
    await t.run(spec("a:1")); await t.run(spec("b:1")); await t.run(spec("c:1"));
    expect(recentOutcomes().map((o) => `${o.kind}:${o.outcome}:${o.code}`)).toEqual(["a.1:confirmed:null", "b.1:rejected:conflict", "c.1:unknown:null"]);
    expect(JSON.stringify(recentOutcomes())).not.toMatch(/SECRET|private note|Keynote/);
  });
  it("the bundle carries them with the clock offset and says when the offset is old", () => {
    recordOutcome({ key: "create:task", outcome: "confirmed" });
    const b = buildDiagnostics({ build: "b", userAgent: null, viewport: null, online: true, clockOffsetMs: 1200, clockHealth: "stale", connection: "connected", recent: [...recentOutcomes()], eventId: null, planVersion: null, route: null }, 0);
    expect(b.recent).toHaveLength(1);
    expect(b.clock).toMatchObject({ offsetMs: 1200, health: "stale" });
    expect(String((b.clock as { note: string }).note)).toContain("OLD");
  });
});
