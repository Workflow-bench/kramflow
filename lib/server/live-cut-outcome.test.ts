import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Batch 2 R1 F3: a Cut is two facts. The live move (accepted, never undone) and the plan change (which may not stick). The REAL command
// client reads both from the REAL handler, over the in-memory model (live-fake-db.ts). A repeat of the Cut never re-runs the plan change.
vi.mock("server-only", () => ({}));
import { makeFakeLive, PROGRAMS } from "./live-fake-db";
import { LiveCommandClient, type Outcome } from "@/lib/live-command-client";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: vi.fn() }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async () => {} }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { runLiveAction } = await import("@/lib/server/live-action");

const A = "op-aaaa1111";
const TRUSTED = { eventId: "event-a", userId: "user-a" };
let ids = 0;
let answers: Record<string, unknown>[] = [];
function client() {
  return new LiveCommandClient({
    eventId: "event-a",
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: Date.now,
    setTimeout,
    clearTimeout: (x) => clearTimeout(x as never),
    applyRow: () => {},
    fetch: (async (_u: string, i: RequestInit) => {
      const res = await runLiveAction(new Request("http://x/api/live", i), TRUSTED);
      answers.push(await res.clone().json());
      return res;
    }) as typeof fetch,
  });
}
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;
const p2 = () => PROGRAMS.find((p) => p.id === "p2")!;
const accepted = (c: LiveCommandClient) => c.getLastOutcome() as Extract<Outcome, { kind: "accepted" }>;

beforeEach(() => {
  fake.reset(A);
  answers = [];
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});

describe("what a Cut did to the PLAN reaches the client, apart from the live move and the execution record", () => {
  it("success: the show moved AND the plan cancelled the cue with its reason; execution recorded or not is a different field", async () => {
    db.runEventsEnabled = true;
    const c = client();
    expect(await c.send({ action: "cutCue", reason: "Overran", clientId: A })).toBe(true);
    expect(order()).toBe(3);
    expect(p2()).toMatchObject({ status: "cut", cancel_reason: "Overran" });
    expect(accepted(c).cut).toEqual({ recorded: true, programId: "p2", cueName: "Cue 2", reasonStored: true });
    expect(accepted(c).execution).toMatchObject({ recorded: expect.anything() });
  });
  it("a CONFLICTING cue edit: accepted live move, plan NOT cancelled, the client says so (with the cue and why); the execution record can still be recorded", async () => {
    db.runEventsEnabled = true;
    const real = Object.getOwnPropertyDescriptor(p2(), "version")!;
    let reads = 0;
    Object.defineProperty(p2(), "version", { configurable: true, get: () => (reads++ === 0 ? 1 : 2), set: (v) => Object.defineProperty(p2(), "version", { ...real, value: v, writable: true }) });
    try {
      const c = client();
      expect(await c.send({ action: "cutCue", reason: "Overran", clientId: A })).toBe(true); // the LIVE command was accepted
      expect(order()).toBe(3);
      expect(p2().status).toBe("confirmed");
      expect(accepted(c).cut).toEqual({ recorded: false, programId: "p2", cueName: "Cue 2", why: "changed" });
      expect(accepted(c).execution).toMatchObject({ enabled: true });
      // and the execution LOG records that the plan cancel did not happen
      expect(db.runEvents.find((e) => e.kind === "cut")!.detail).toMatchObject({ planCancelRecorded: false });
    } finally {
      Object.defineProperty(p2(), "version", { ...real, value: 1 });
    }
  });
  it("a database ERROR on the cancellation, with the execution log NOT installed: still partial, still said, independent of the log", async () => {
    db.runEventsEnabled = false;
    db.programUpdateError = { code: "57014", message: "statement timeout" };
    const c = client();
    expect(await c.send({ action: "cutCue", reason: "Overran", clientId: A })).toBe(true);
    expect(order()).toBe(3);
    expect(accepted(c).cut).toMatchObject({ recorded: false, why: "error" });
    expect(accepted(c).execution).toEqual({ enabled: false, recorded: false });
    expect(p2().status).toBe("confirmed");
  });
  it("a cue that is already gone is refused BEFORE anything moves (so there is no partial result to report)", async () => {
    const idx = PROGRAMS.findIndex((p) => p.id === "p2");
    const [removed] = PROGRAMS.splice(idx, 1);
    try {
      const c = client();
      expect(await c.send({ action: "cutCue", reason: "Overran", clientId: A })).toBe(false);
      expect(order()).toBe(1);
    } finally {
      PROGRAMS.splice(idx, 0, removed);
    }
  });
  it("before the planning migration (no cancellation columns) the plan still marks the cue cut; the reason is NOT stored with it and the answer says so", async () => {
    db.cancelColumns = false;
    const c = client();
    await c.send({ action: "cutCue", reason: "Overran", clientId: A });
    expect(accepted(c).cut).toEqual({ recorded: true, programId: "p2", cueName: "Cue 2", reasonStored: false });
    expect(p2().status).toBe("cut");
  });
  it("a REPLAY of a Cut re-runs nothing: no second plan write, no second move, and no `cut` field to mislead", async () => {
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    const body = { action: "cutCue", reason: "Overran", clientId: A, commandId: "00000000-0000-4000-8000-0000000000c1", requireReceipt: true };
    const run = () => runLiveAction(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }), TRUSTED);
    const first = await (await run()).json();
    expect(first.cut).toMatchObject({ recorded: true });
    const writes = db.programWrites.length;
    const pos = order();
    const j = await (await run()).json();
    expect(j).toMatchObject({ ok: true, replayed: true });
    expect(j.cut).toBeUndefined();
    expect(db.programWrites.length).toBe(writes);
    expect(order()).toBe(pos);
  });
});
