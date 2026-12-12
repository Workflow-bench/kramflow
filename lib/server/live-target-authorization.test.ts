import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Batch 2 R1, F1: a command is authorized against the show(s) it ACTUALLY changes, resolved from the live row the write is based on,
// and the write is fenced to that same row. Real handler and real capability module over in-memory models (live-fake-db.ts). Each
// denied case asserts that NOTHING was written anywhere: live row, cues, audit, receipts, run log.
vi.mock("server-only", () => ({}));
import { makeFakeLive, PROGRAMS } from "./live-fake-db";
import { liveTargetsFor } from "@/lib/domain/live-capabilities";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
let grants: Grant[] = [];
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u-limited", eventId, role: "viewer" as const }) }));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => grants }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async (_s: unknown, eventId: string, _u: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: "n", created_at: new Date().toISOString() }) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { PATCH } = await import("@/app/api/live/route");

const A = "op-aaaa1111";
const showA = (role: Grant["role"]): Grant => ({ role, scope: { kind: "show", id: "session-a" } });
const showB = (role: Grant["role"]): Grant => ({ role, scope: { kind: "show", id: "session-b" } });
const eventWide = (role: Grant["role"]): Grant => ({ role, scope: { kind: "event", id: "event-a" } });
const send = (body: Record<string, unknown>) => PATCH(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", clientId: A, ...body }) }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;
const progress = () => db.live.progress_by_session as Record<string, { currentOrder: number } | undefined>;
const snapshot = () => JSON.stringify({ live: db.live, activity: db.activity.length, receipts: db.receipts.size, runEvents: db.runEvents.length, programs: PROGRAMS.map((p) => [p.id, p.version, p.status]) });

beforeEach(() => {
  fake.reset(A);
  grants = [];
  db.live = { ...db.live, progress_by_session: { "session-a": { currentOrder: 1, startedAt: "2026-01-01T00:00:00.000Z" }, "session-b": { currentOrder: 2, startedAt: "2026-01-01T00:00:00.000Z" } } };
  db.runEventsEnabled = true;
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});

describe("a show-scoped controller reaches only its own show", () => {
  it("resetSession of ANOTHER show is refused with no side effect; of its own show it works", async () => {
    grants = [showA("controller")];
    const before = snapshot();
    const r = await json(await send({ action: "resetSession", sessionId: "session-b" }));
    expect(r).toMatchObject({ status: 403, code: "capability_required", capability: "live.control" });
    expect(snapshot()).toBe(before);
    expect(progress()["session-b"]).toBeDefined();
    expect((await json(await send({ action: "resetSession", sessionId: "session-a" }))).status).toBe(200);
    expect(progress()["session-a"]).toBeUndefined();
    expect(progress()["session-b"]).toBeDefined();
  });
  it("the event-wide reset needs an EVENT-wide grant", async () => {
    grants = [showA("controller")];
    const before = snapshot();
    expect((await json(await send({ action: "reset" }))).status).toBe(403);
    expect(snapshot()).toBe(before);
    grants = [eventWide("controller")];
    expect((await json(await send({ action: "reset" }))).status).toBe(200);
    expect(progress()).toEqual({});
  });
  it("selecting a show needs authority over BOTH the show it leaves and the show it takes", async () => {
    for (const g of [[showA("controller")], [showB("controller")]]) {
      grants = g;
      fake.reset(A);
      const before = snapshot();
      expect((await json(await send({ action: "selectSession", sessionId: "session-b" }))).status, JSON.stringify(g)).toBe(403);
      expect(snapshot()).toBe(before);
    }
    grants = [showA("controller"), showB("controller")];
    fake.reset(A);
    expect((await json(await send({ action: "selectSession", sessionId: "session-b" }))).status).toBe(200);
    expect(db.live.active_session_id).toBe("session-b");
  });
  it("a caller (live.call) cannot mutate another show's notes; its own show's notes work; an unknown cue is a 404 and writes nothing", async () => {
    grants = [showA("caller")];
    const before = snapshot();
    expect(await json(await send({ action: "setNotes", programId: "b1", notes: "x" }))).toMatchObject({ status: 403, capability: "live.call" });
    expect(snapshot()).toBe(before);
    expect((await json(await send({ action: "setNotes", programId: "p1", notes: "Mic 2" }))).status).toBe(200);
    expect((db.live.notes_overrides as Record<string, string>).p1).toBe("Mic 2");
    expect((await json(await send({ action: "setNotes", programId: "nope", notes: "x" }))).status).toBe(404);
    expect((db.live.notes_overrides as Record<string, string>).nope).toBeUndefined();
  });
  it("lease actions are judged on the active show: a controller of ANOTHER show cannot claim, take over or hand off", async () => {
    grants = [showB("controller")];
    fake.reset("op-holder99");
    const before = snapshot();
    for (const body of [{ action: "claimControl" }, { action: "claimControl", force: true, reason: "Taking over" }, { action: "releaseControl" }, { action: "requestControl" }]) {
      expect((await json(await send(body))).status, body.action).toBe(403);
    }
    expect(snapshot()).toBe(before);
  });
  it("commands on the ACTIVE show need the capability there; the same grant on a different show gives nothing", async () => {
    grants = [showB("controller")];
    const before = snapshot();
    for (const body of [{ action: "next", maxOrder: 5 }, { action: "skipCue", reason: "Late" }, { action: "setAlert", alert: { message: "x", severity: "info" } }, { action: "correctTimer", deltaSeconds: 5 }]) {
      expect((await json(await send(body))).status, body.action).toBe(403);
    }
    expect(snapshot()).toBe(before);
  });
});

describe("the authorization and the write are bound to the same state", () => {
  it("the live show changing AFTER the request read it cannot move the write onto a show nobody authorized: refused, nothing on show B changes", async () => {
    grants = [showA("caller")];
    let flipped = false;
    db.gate = async () => {
      if (flipped) return;
      flipped = true; // another operator switches the show right after this request took its snapshot
      db.live = { ...db.live, version: (db.live.version as number) + 1, active_session_id: "session-b" };
    };
    const r = await json(await send({ action: "togglePause" }));
    expect(r.status).toBe(409); // the version compare-and-swap refuses: the row it was authorized against is gone
    expect(db.live.active_session_id).toBe("session-b");
    expect(db.live.paused_at).toBeNull();
    expect(db.activity).toEqual([]);
    expect(db.runEvents).toEqual([]);
  });
  it("and with receipts on, no receipt is written for the refused write", async () => {
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    grants = [showA("caller")];
    let flipped = false;
    db.gate = async () => {
      if (flipped) return;
      flipped = true;
      db.live = { ...db.live, version: (db.live.version as number) + 1, active_session_id: "session-b" };
    };
    const r = await json(await send({ action: "togglePause", commandId: "00000000-0000-4000-8000-0000000000e1" }));
    expect(r.status).toBe(409);
    expect(db.receipts.size).toBe(0);
    expect(db.live.paused_at).toBeNull();
  });
  it("a command that already APPLIED is still recognised as a replay after the show has moved on (the guarantee is kept), while a NEW command is refused", async () => {
    process.env.LIVE_COMMAND_RECEIPTS = "on";
    grants = [showA("caller")];
    const body = { action: "togglePause", commandId: "00000000-0000-4000-8000-0000000000e2" };
    expect((await json(await send(body))).status).toBe(200);
    db.live = { ...db.live, version: (db.live.version as number) + 1, active_session_id: "session-b" }; // the show moved to B
    const again = await json(await send(body));
    expect(again).toMatchObject({ status: 200, replayed: true });
    expect(db.receipts.size).toBe(1);
    expect((await json(await send({ action: "togglePause", commandId: "00000000-0000-4000-8000-0000000000e3" }))).status).toBe(403);
  });
  it("the client's expected context is not permission: naming show A in `expected` does not authorize a command on B", async () => {
    grants = [showA("controller")];
    db.live = { ...db.live, active_session_id: "session-b" };
    const before = snapshot();
    expect((await json(await send({ action: "next", maxOrder: 2, expected: { sessionId: "session-a", order: 1 } }))).status).toBe(403);
    expect(snapshot()).toBe(before);
  });
  it("membership with no grant at all still gets nothing, and an event-wide caller is not given controller powers", async () => {
    grants = [];
    expect((await json(await send({ action: "next", maxOrder: 5 }))).status).toBe(403);
    grants = [eventWide("caller")];
    expect((await json(await send({ action: "next", maxOrder: 5 }))).status).toBe(200);
    expect((await json(await send({ action: "resetSession", sessionId: "session-b" }))).status).toBe(403);
    expect((await json(await send({ action: "reset" }))).status).toBe(403);
  });
});

describe("every action's target, in one table (audit)", () => {
  const ALL = ["start", "next", "previous", "jumpTo", "finish", "togglePause", "correctTimer", "skipCue", "cutCue", "setAlert", "dismissAlert", "claimControl", "renewControl", "releaseControl", "requestControl", "handoffControl"];
  it("the ordinary actions all act on the ACTIVE show (the event when none is active)", () => {
    for (const a of ALL) {
      expect(liveTargetsFor(a, {}, "session-a"), a).toEqual([{ kind: "show", id: "session-a" }]);
      expect(liveTargetsFor(a, {}, null), a).toEqual([{ kind: "event" }]);
    }
  });
  it("reset is the event; resetSession is its named show; selectSession is both shows; setNotes is the cue's show; unresolvable targets are null (denied)", () => {
    expect(liveTargetsFor("reset", {}, "session-a")).toEqual([{ kind: "event" }]);
    expect(liveTargetsFor("resetSession", { sessionId: "session-b" }, "session-a")).toEqual([{ kind: "show", id: "session-b" }]);
    expect(liveTargetsFor("resetSession", {}, "session-a")).toBeNull();
    expect(liveTargetsFor("selectSession", { sessionId: "session-b" }, "session-a")).toEqual([{ kind: "show", id: "session-b" }, { kind: "show", id: "session-a" }]);
    expect(liveTargetsFor("selectSession", { sessionId: "session-b" }, null)).toEqual([{ kind: "show", id: "session-b" }]);
    expect(liveTargetsFor("setNotes", {}, "session-a", "session-b")).toEqual([{ kind: "show", id: "session-b" }]);
    expect(liveTargetsFor("setNotes", {}, "session-a", null)).toBeNull();
  });
});

