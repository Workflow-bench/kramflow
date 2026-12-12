import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-316: the proposed adapter contract (lib/integrations/control.ts authorizeControl) exercised against the REAL capability logic (authorizeLiveCommand: roles, scoped grants, show scope)
// and a lease read from the in-memory live model, using a trusted SYNTHETIC actor per case. The bridge below exists only in this test; it is not application code, nothing calls the live
// handler (the live state is asserted untouched), and CONTROL_ADAPTERS_ENABLED stays false. This is protocol evidence over a model, NOT real RLS, concurrency, session or device proof.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "@/lib/server/live-fake-db";
import type { Grant } from "@/lib/domain/capabilities";
import { advance, arm, authorizeControl, CONTROL_ADAPTERS_ENABLED, disarm, settle, ACK_DEADLINE_MS, type AdapterConfig, type Arming, type ControlAction, type Receipt } from "@/lib/integrations/control";

const fake = makeFakeLive();
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
const users: Record<string, { role: "owner" | "editor" | "viewer" } | "revoked"> = {};
const grants: Record<string, Grant[]> = {};
let current = "u-owner";
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (eventId: string) => {
    const u = users[current];
    if (!u || u === "revoked") return NextResponse.json({ ok: false }, { status: 404 });
    return { userId: current, eventId, role: u.role };
  },
}));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async (_c: unknown, _e: string, userId: string) => grants[userId] ?? [] }));
const { authorizeLiveCommand } = await import("@/lib/server/live-auth");

const NOW = 1_800_000_000_000;
const LIVE_ACTION: Record<ControlAction, string> = { next: "next", hold: "togglePause", resume: "togglePause", start: "start" };
const cfg: AdapterConfig = { kind: "companion", label: "Booth deck", targetHost: "deck.local", allowedHosts: ["deck.local"], commands: { go: "next", pause: "hold", begin: "start" } };
const run = { runId: "run-1", issueVersion: 3 };
const CLIENT = "adapter-aaaa1111";
let seen = new Set<string>();
const handled: string[] = [];
const armed = (o: Partial<Parameters<typeof arm>[0]> = {}): Arming => { const a = arm({ ...run, commands: ["next", "hold", "start"], armedBy: "u-owner", nowMs: NOW, minutes: 30, ...o }); if ("error" in a) throw new Error(a.error); return a; };

/** The synthetic bridge: who the adapter acts as, the capability from the real logic, the lease from the live model, then the contract's own decision. Allowed commands are only RECORDED. */
async function bridge(o: { user?: string; client?: string; command?: string; commandId?: string; arming?: Arming | null; now?: number; runNow?: { runId: string | null; issueVersion: number | null }; enabled?: boolean }) {
  current = o.user ?? "u-owner";
  const command = o.command ?? "go";
  const action = cfg.commands[command];
  const live = action ? LIVE_ACTION[action] : "launchRockets";
  const auth = await authorizeLiveCommand("event-a", live, async () => "session-a");
  const d = authorizeControl(cfg, o.arming === undefined ? armed() : o.arming, seen, { command, commandId: o.commandId ?? "0123456789abcdef", actorCan: !(auth instanceof NextResponse), leaseHolderIsActor: fake.db.live.controller_id === (o.client ?? CLIENT), runId: (o.runNow ?? run).runId, issueVersion: (o.runNow ?? run).issueVersion, nowMs: o.now ?? NOW }, o.enabled ?? true);
  if (d.allow) { seen.add(o.commandId ?? "0123456789abcdef"); handled.push(d.action); }
  return d;
}
beforeEach(() => {
  fake.reset(CLIENT);
  seen = new Set();
  handled.length = 0;
  for (const k of Object.keys(users)) delete users[k];
  for (const k of Object.keys(grants)) delete grants[k];
  Object.assign(users, { "u-owner": { role: "owner" }, "u-viewer": { role: "viewer" }, "u-editor": { role: "editor" }, "u-ctl": { role: "viewer" }, "u-obs": { role: "viewer" }, "u-other": { role: "viewer" } });
  grants["u-ctl"] = [{ role: "controller", scope: { kind: "show", id: "session-a" } }];
  grants["u-obs"] = [{ role: "observer", scope: { kind: "show", id: "session-a" } }];
});
const untouched = () => { expect(fake.db.live.version).toBe(10); expect(fake.db.programWrites).toHaveLength(0); expect(fake.db.live.paused_at).toBeNull(); };

describe("adapter contract over the real authority logic (KF-316)", () => {
  it("the flag is off: even a perfectly authorized, leased, armed request is refused as disabled", async () => {
    expect(CONTROL_ADAPTERS_ENABLED).toBe(false);
    expect(authorizeControl(cfg, armed(), seen, { command: "go", commandId: "0123456789abcdef", actorCan: true, leaseHolderIsActor: true, ...run, nowMs: NOW })).toMatchObject({ allow: false, code: "disabled" });
    untouched();
  });
  it("a controller on this show, holding the lease, with a fresh matching arming, is allowed (decision only; nothing runs)", async () => {
    expect(await bridge({ user: "u-ctl" })).toEqual({ allow: true, action: "next" });
    expect(handled).toEqual(["next"]);
    untouched();
  });
  it("denied scope: viewer, editor, observer-scoped and revoked actors are refused for every command, with the lease and arming otherwise perfect", async () => {
    for (const u of ["u-viewer", "u-editor", "u-obs", "u-other", "u-nobody"]) for (const c of ["go", "pause", "begin"]) expect(await bridge({ user: u, command: c, commandId: `${u}-${c}`.padEnd(16, "0") }), `${u} ${c}`).toMatchObject({ allow: false, code: "not_permitted" });
    users["u-ctl"] = "revoked";
    expect(await bridge({ user: "u-ctl" })).toMatchObject({ allow: false, code: "not_permitted" });
    expect(handled).toEqual([]);
    untouched();
  });
  it("a caller-scoped grant may Next and Hold but never Start, as in the app", async () => {
    grants["u-other"] = [{ role: "caller", scope: { kind: "show", id: "session-a" } }];
    expect(await bridge({ user: "u-other", command: "go" })).toMatchObject({ allow: true });
    expect(await bridge({ user: "u-other", command: "begin", commandId: "aaaaaaaaaaaaaaaa" })).toMatchObject({ allow: false, code: "not_permitted" });
    grants["u-other"] = [{ role: "controller", scope: { kind: "show", id: "another-show" } }];
    expect(await bridge({ user: "u-other", commandId: "bbbbbbbbbbbbbbbb" })).toMatchObject({ allow: false, code: "not_permitted" });
  });
  it("the lease: the owner's broad role does not help from a device that does not hold it", async () => {
    expect(await bridge({ user: "u-owner", client: "adapter-bbbb2222" })).toMatchObject({ allow: false, code: "no_lease" });
    fake.reset(null); // nobody holds the show
    expect(await bridge({ user: "u-owner" })).toMatchObject({ allow: false, code: "no_lease" });
    expect(handled).toEqual([]);
  });
  it("wrong run, wrong issued version and a run that ended are all stale; the answer names the reason", async () => {
    expect(await bridge({ runNow: { runId: "run-2", issueVersion: 3 } })).toMatchObject({ allow: false, code: "stale_run", reason: expect.stringContaining("run changed") });
    expect(await bridge({ runNow: { runId: "run-1", issueVersion: 4 }, commandId: "cccccccccccccccc" })).toMatchObject({ allow: false, code: "stale_run", reason: expect.stringContaining("issued version") });
    expect(await bridge({ runNow: { runId: null, issueVersion: null }, commandId: "dddddddddddddddd" })).toMatchObject({ allow: false, code: "stale_run" });
  });
  it("unarmed, expired and disarmed are all refused; a disarm after a good command stops the next one", async () => {
    expect(await bridge({ arming: null })).toMatchObject({ allow: false, code: "not_armed" });
    expect(await bridge({ now: NOW + 31 * 60_000, commandId: "eeeeeeeeeeeeeeee" })).toMatchObject({ allow: false, code: "not_armed" });
    const a = armed();
    expect(await bridge({ arming: a, commandId: "1111111111111111" })).toMatchObject({ allow: true });
    expect(await bridge({ arming: disarm(a, NOW + 1000), now: NOW + 2000, commandId: "2222222222222222" })).toMatchObject({ allow: false, code: "not_armed" });
    expect(await bridge({ arming: armed({ commands: ["hold"] }), commandId: "3333333333333333" })).toMatchObject({ allow: false, code: "not_mapped" });
  });
  it("a duplicate delivery is answered as a duplicate and is not recorded twice; a different id is a new command", async () => {
    expect(await bridge({ commandId: "4444444444444444" })).toMatchObject({ allow: true });
    expect(await bridge({ commandId: "4444444444444444" })).toMatchObject({ allow: false, code: "duplicate" });
    expect(await bridge({ commandId: "5555555555555555" })).toMatchObject({ allow: true });
    expect(handled).toEqual(["next", "next"]);
  });
  it("isolated actors: one adapter's handled ids and disarm never decide for another show/actor, and each needs its own lease", async () => {
    const mine = new Set<string>();
    const theirs = new Set<string>();
    const call = (set: Set<string>, client: string) => { current = "u-ctl"; return authorizeControl(cfg, armed(), set, { command: "go", commandId: "6666666666666666", actorCan: true, leaseHolderIsActor: fake.db.live.controller_id === client, ...run, nowMs: NOW }, true); };
    expect(call(mine, CLIENT)).toMatchObject({ allow: true });
    mine.add("6666666666666666");
    expect(call(mine, CLIENT)).toMatchObject({ allow: false, code: "duplicate" });
    expect(call(theirs, "adapter-cccc3333")).toMatchObject({ allow: false, code: "no_lease" }); // another actor does not inherit my lease, and my seen ids are not theirs
    expect(call(theirs, CLIENT)).toMatchObject({ allow: true }); // the same id on a separate adapter instance with its own record is its own decision
  });
  it("an unmapped or unknown command is refused even for the owner", async () => {
    expect(await bridge({ command: "reset", commandId: "7777777777777777" })).toMatchObject({ allow: false });
    expect(await bridge({ command: "launchRockets" })).toMatchObject({ allow: false });
  });
});

describe("receipts for external commands (KF-319, protocol only)", () => {
  const start: Receipt = { commandId: "c1", stage: "requested", atMs: NOW };
  it("stages move forward one at a time; a repeated stage (duplicate receipt) and a skip are refused", () => {
    const acc = advance(start, "accepted", NOW + 1) as Receipt;
    expect(acc.stage).toBe("accepted");
    expect(advance(acc, "accepted", NOW + 2)).toHaveProperty("error");
    expect(advance(acc, "device_acknowledged", NOW + 2)).toHaveProperty("error");
    expect(advance(start, "observed", NOW + 2)).toHaveProperty("error");
  });
  it("sent with no answer by the deadline becomes UNKNOWN, not failed and not done; a late acknowledgement may still arrive", () => {
    const sent: Receipt = { commandId: "c1", stage: "sent", atMs: NOW };
    expect(settle(sent, NOW + ACK_DEADLINE_MS - 1).stage).toBe("sent");
    const unknown = settle(sent, NOW + ACK_DEADLINE_MS + 1);
    expect(unknown.stage).toBe("unknown");
    expect((advance(unknown, "device_acknowledged", NOW + 9000) as Receipt).stage).toBe("device_acknowledged");
    expect(advance(unknown, "requested", NOW + 9000)).toHaveProperty("error"); // never back to the start
    expect(advance(unknown, "observed", NOW + 9000)).toHaveProperty("error"); // never skips the device acknowledgement
    expect(advance(unknown, "accepted", NOW + 9000)).toHaveProperty("error");
  });
});
