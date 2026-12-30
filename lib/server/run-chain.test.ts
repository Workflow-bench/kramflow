import { describe, expect, it, vi } from "vitest";

// readRunChain: the records of a run and of the runs it continues (KF-11). A recovery from Finish opens a new run and names the run it continues in the detail of its first command.
vi.mock("server-only", () => ({}));
import { readRunChain } from "./run-log";

type Ev = { id: string; seq: number; run_id: string; kind: string; action?: string; detail?: Record<string, unknown> | null; occurred_at: string };
function client(events: Ev[], opts: { failRun?: string } = {}) {
  return {
    from: () => {
      let runId: string | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q; q.order = () => q; q.limit = () => q;
      q.eq = (k: string, v: string) => { if (k === "run_id") runId = v; return q; };
      q.then = (res: (v: unknown) => void) => res(opts.failRun && runId === opts.failRun ? { data: null, error: { code: "57014", message: "timeout" } } : { data: events.filter((e) => !runId || e.run_id === runId).map((e) => ({ ...e })).sort((a, b) => b.seq - a.seq), error: null });
      return q;
    },
  } as never;
}
const ev = (seq: number, run_id: string, kind: string, detail: Ev["detail"] = null): Ev => ({ id: `e${seq}`, seq, run_id, kind, detail, occurred_at: `2026-01-01T00:00:0${seq}Z` });

describe("readRunChain", () => {
  it("returns a run with no continuation as itself", async () => {
    const r = await readRunChain(client([ev(1, "r1", "command"), ev(2, "r1", "arrival")]), "evt", "r1");
    expect(r).toMatchObject({ enabled: true, ok: true, chain: ["r1"] });
    expect((r as unknown as { events: Ev[] }).events.map((e) => e.seq)).toEqual([1, 2]);
  });
  it("puts the run it continues first, oldest first, and follows a chain of recoveries", async () => {
    const events = [ev(1, "r1", "command"), ev(2, "r1", "departure"), ev(3, "r2", "command", { continuesRunId: "r1" }), ev(4, "r2", "arrival"), ev(5, "r3", "command", { continuesRunId: "r2" }), ev(6, "r3", "arrival")];
    const r = await readRunChain(client(events), "evt", "r3");
    expect((r as { chain: string[] }).chain).toEqual(["r1", "r2", "r3"]);
    expect((r as unknown as { events: Ev[] }).events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("is cycle-safe and bounded", async () => {
    const loop = [ev(1, "a", "command", { continuesRunId: "b" }), ev(2, "b", "command", { continuesRunId: "a" })];
    expect((await readRunChain(client(loop), "evt", "a") as { chain: string[] }).chain).toEqual(["b", "a"]);
    const long = Array.from({ length: 12 }, (_, i) => ev(i + 1, `r${i}`, "command", i > 0 ? { continuesRunId: `r${i - 1}` } : null));
    expect((await readRunChain(client(long), "evt", "r11", { hops: 3 }) as { chain: string[] }).chain).toHaveLength(4);
  });
  it("an earlier run that cannot be read ends the chain and says so; it does not pretend the chain is whole", async () => {
    const events = [ev(1, "r1", "command"), ev(2, "r2", "command", { continuesRunId: "r1" })];
    const r = await readRunChain(client(events, { failRun: "r1" }), "evt", "r2");
    expect(r).toMatchObject({ enabled: true, ok: true, broken: true, chain: ["r2"] });
  });
  it("a run that cannot be read at all is reported as unreadable, not as empty", async () => {
    expect(await readRunChain(client([], { failRun: "r1" }), "evt", "r1")).toMatchObject({ enabled: true, ok: false });
  });
});
