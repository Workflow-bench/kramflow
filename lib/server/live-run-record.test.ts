import { beforeEach, describe, expect, it, vi } from "vitest";

// The live route records the run a command starts or ends, without ever letting the history row decide whether the
// show starts. The runs module itself is covered in runs.test.ts; here only the wiring and the failure policy.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "./live-fake-db";
const fake = makeFakeLive();
const h = vi.hoisted(() => ({ supabase: null as unknown, started: [] as unknown[], ended: [] as unknown[], mode: "ok" as "ok" | "disabled" | "throws" | "fails" }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async () => {} }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => [{ id: "session-a", items: [] }] }));
vi.mock("@/lib/server/runs", () => ({
  startLiveRun: async (_c: unknown, input: unknown) => {
    h.started.push(input);
    if (h.mode === "throws") throw new Error("boom");
    if (h.mode === "disabled") return { enabled: false };
    if (h.mode === "fails") return { enabled: true, ok: false, message: "x" };
    return { enabled: true, ok: true, value: { created: true, run: { id: "run-1", basis: { kind: "draft", contentHash: "h" } } } };
  },
  endLiveRun: async (_c: unknown, input: unknown) => (h.ended.push(input), { enabled: true, ok: true, value: { ended: true } }),
}));
const { runLiveAction } = await import("./live-action");
const A = "op-aaaa1111";
const U = { eventId: "event-a", userId: "user-a" };
const send = async (body: Record<string, unknown>) => {
  const r = await runLiveAction(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", clientId: A, ...body }) }), U);
  return { status: r.status, ...((await r.json()) as Record<string, unknown>) } as Record<string, unknown> & { status: number };
};

beforeEach(() => {
  fake.reset(A);
  fake.db.live = { ...fake.db.live, progress_by_session: {} };
  h.started = [];
  h.ended = [];
  h.mode = "ok";
});

describe("run records around live commands", () => {
  it("Start records a live run for the active show and says which plan it pinned", async () => {
    const r = await send({ action: "start" });
    expect(r).toMatchObject({ status: 200, ok: true, run: { enabled: true, recorded: true, id: "run-1", basis: { kind: "draft" } } });
    expect(h.started).toMatchObject([{ eventId: "event-a", showId: "session-a", actor: { userId: "user-a" } }]);
  });
  it("a failing, throwing or unavailable run record never stops the show from starting, and the answer says it was not recorded", async () => {
    for (const mode of ["throws", "fails", "disabled"] as const) {
      fake.reset(A);
      fake.db.live = { ...fake.db.live, progress_by_session: {} };
      h.mode = mode;
      const r = await send({ action: "start" });
      expect(r.status, mode).toBe(200);
      expect((r.run as { recorded: boolean }).recorded, mode).toBe(false);
      expect(((fake.db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"]).currentOrder, mode).toBe(1); // the show DID start
    }
  });
  it("Finish ends the run and Reset session aborts that show's run; an event-wide Reset aborts every running one; plain Next records nothing", async () => {
    await send({ action: "next", maxOrder: 5 });
    expect(h.started).toHaveLength(0);
    expect(h.ended).toHaveLength(0);
    fake.db.live = { ...fake.db.live, progress_by_session: { "session-a": { currentOrder: 2, startedAt: null } } };
    await send({ action: "finish", maxOrder: 5 });
    expect(h.ended.at(-1)).toMatchObject({ showId: "session-a", state: "ended" });
    fake.db.live = { ...fake.db.live, progress_by_session: { "session-a": { currentOrder: 2, startedAt: null } }, controller_id: A, controller_claimed_at: new Date().toISOString() };
    await send({ action: "resetSession", sessionId: "session-a" });
    expect(h.ended.at(-1)).toMatchObject({ showId: "session-a", state: "aborted" });
    fake.db.live = { ...fake.db.live, progress_by_session: { "session-a": { currentOrder: 2, startedAt: null }, other: { currentOrder: 1, startedAt: null } }, controller_id: A, controller_claimed_at: new Date().toISOString() };
    h.ended = [];
    await send({ action: "reset" });
    expect(h.ended.map((e) => (e as { showId: string }).showId).sort()).toEqual(["other", "session-a"]);
  });
  it("a refused start (locked, stale screen) records no run", async () => {
    fake.db.live = { ...fake.db.live, controller_id: "op-other", controller_claimed_at: new Date().toISOString(), progress_by_session: {} };
    expect((await send({ action: "start" })).status).toBe(423);
    expect(h.started).toHaveLength(0);
  });
});
