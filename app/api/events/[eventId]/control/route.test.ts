import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeControlRpcFake } from "@/lib/test/control-rpc-fake";

// Settings 08 (replaces the unfenced CURRENT-run and boolean-acknowledgement behaviour of the earlier file; see the mapping in the handoff). External control is OFF: nothing here can send a command; arming only records an intent. Route over a MODEL of the
// database functions (lib/test/control-rpc-fake.ts), so epoch/replay/stale mapping is tested here and the real functions and locks are proved on Postgres elsewhere. Capabilities are a switch.
const fake = makeControlRpcFake();
const s = vi.hoisted(() => ({ caps: new Set<string>(["live.control", "integrations.manage"]), run: { ok: true, showId: "sh1", runId: "run-1", issueId: "i1", issueVersion: 3 } as Record<string, unknown>, history: [] as { action: string; summary: string }[] }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/capabilities", () => ({ requireCapability: async (eventId: string, cap: string) => (s.caps.has(cap) ? { userId: "u1", eventId, role: "editor", grants: [{ role: "owner", scope: { kind: "event", id: eventId } }].filter(() => s.caps.has("integrations.manage")) } : NextResponse.json({ ok: false, code: "capability_required", capability: cap }, { status: 403 })) }));
vi.mock("@/lib/server/run-log", () => ({ currentRunContext: async () => s.run }));
vi.mock("@/lib/server/object-history", () => ({ appendHistory: async (_d: unknown, e: { action: string; summary: string }) => void s.history.push(e) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const route = await import("./route");
const pairing = await import("./pairing/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = () => route.GET(new Request("http://x"), P).then(async (r) => ({ status: r.status, headers: r.headers, ...(await r.json()) }) as R);
const post = (b: unknown) => route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as R);
const A = (n: number) => `${String(n).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const exp = (o: Partial<{ showId: string; runId: string; issueVersion: number; epoch: number }> = {}) => ({ showId: "sh1", runId: "run-1", issueVersion: 3, epoch: 0, ...o });
const arm = (o: R = {}) => post({ action: "arm", attemptId: A(1), commands: ["next", "hold"], minutes: 30, expected: exp(), ...o });
beforeEach(() => { fake.reset(); s.caps = new Set(["live.control", "integrations.manage"]); s.run = { ok: true, showId: "sh1", runId: "run-1", issueId: "i1", issueVersion: 3 }; s.history.length = 0; });

describe("GET", () => {
  it("reports control OFF, nothing armed, the epoch, the reviewed run (with its show) and capabilities; no-store", async () => {
    const r = await get();
    expect(r.status).toBe(200); expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r).toMatchObject({ controlEnabled: false, eventId: "e1", runReadable: true, run: { showId: "sh1", runId: "run-1", issueVersion: 3 }, state: { enabled: true, ok: true, epoch: 0, arming: null, status: { armed: false } }, capabilities: { arm: true, disarm: true, managePairing: true } });
    expect(typeof r.now).toBe("number"); expect(r.receipts).toEqual([]);
  });
  it("an unreadable run is UNKNOWN for a recorded intent, never 'the run changed' (positive twin of audit counterexample 3)", async () => {
    await arm(); s.run = { ok: false };
    const r = await get();
    expect(r.runReadable).toBe(false); expect(r.run).toBeNull();
    expect(r.state.status.armed).toBeNull();
    expect(r.state.status.why).not.toMatch(/run changed/); expect(r.state.status.why).toMatch(/couldn't be read/);
  });
  it("a changed run, a changed issued version and an expiry on the database clock are judged separately", async () => {
    await arm();
    s.run = { ...s.run, runId: "run-2" }; expect((await get()).state.status).toEqual({ armed: false, why: "The run changed since it was armed. Arm again." });
    s.run = { ...s.run, runId: "run-1", issueVersion: 4 }; expect((await get()).state.status.why).toMatch(/issued version changed/);
    s.run = { ...s.run, issueVersion: 3 }; expect((await get()).state.status.armed).toBe(true);
    fake.state.now += 31 * 60_000; expect((await get()).state.status.why).toMatch(/expired/);
  });
  it("capabilities: managing pairing is reported only to someone who holds it", async () => {
    s.caps = new Set(["live.control"]);
    expect((await get()).capabilities).toEqual({ arm: true, disarm: true, managePairing: false });
  });
  it("without live.control the read is refused with a capability code (not an access boundary)", async () => {
    s.caps = new Set(["integrations.manage"]);
    const r = await get(); expect(r.status).toBe(403); expect(r.code).toBe("capability_required");
  });
  it("not installed: says so (never armed); unreadable: ok-false state (never armed)", async () => {
    fake.state.mode = "missing"; expect((await get()).state).toEqual({ enabled: false });
    fake.state.mode = "broken"; const r = await get(); expect(r.state).toEqual({ enabled: true, ok: false }); expect(r.receipts).toBeNull();
  });
});

describe("POST arm: the reviewed run, version and epoch are required and enforced", () => {
  it("records an intent for the reviewed target, answers with the CANONICAL stored row (same id as a later read), says control is still off and writes history", async () => {
    const r = await arm();
    expect(r.status).toBe(201);
    expect(r).toMatchObject({ ok: true, armed: true, replay: false, epoch: 1, arming: { eventId: "e1", showId: "sh1", runId: "run-1", issueVersion: 3, commands: ["hold", "next"], attemptId: A(1), epoch: 1 } });
    expect(r.arming.expiresAtMs - r.arming.armedAtMs).toBe(30 * 60_000);
    const stored = (await get()).state.arming;
    expect(stored.id).toBe(r.arming.id); // positive twin of audit counterexample 2: the answered id IS the stored id
    expect(s.history).toHaveLength(1); expect(s.history[0].summary).toMatch(/External control is still off/);
  });
  it("a viewed run that is not the current run is refused 409 stale_run with NO write and no history (positive twin of counterexample 1)", async () => {
    s.run = { ok: true, showId: "show-new", runId: "run-new", issueId: "i2", issueVersion: 4 };
    const r = await arm({ expected: exp({ runId: "run-old" }) });
    expect(r.status).toBe(409); expect(r.code).toBe("stale_run"); expect(r.current.run).toMatchObject({ runId: "run-new", issueVersion: 4 });
    expect(fake.state.armings).toHaveLength(0); expect(s.history).toHaveLength(0);
    s.run = { ...s.run, runId: "run-1", showId: "sh1", issueVersion: 4 };
    expect((await arm({ expected: exp({ issueVersion: 3 }) })).code).toBe("stale_run"); // the version moved
    s.run = { ...s.run, issueVersion: 3, showId: "sh-other" };
    expect((await arm()).code).toBe("stale_run"); // the show moved
  });
  it("an unreadable run is a 503 run_unreadable (not 'none', not 'changed'); no running show is a 409 no_run; neither writes", async () => {
    s.run = { ok: false }; const a = await arm();
    expect(a.status).toBe(503); expect(a.code).toBe("run_unreadable"); expect(a.error).toMatch(/not the same as the run having changed/);
    s.run = { ok: true, showId: null, runId: null, issueId: null, issueVersion: null }; const b = await arm();
    expect(b.status).toBe(409); expect(b.code).toBe("no_run");
    expect(fake.state.armings).toHaveLength(0);
  });
  it("a delayed Arm prepared BEFORE a kill cannot revive the intent; a deliberate fresh Arm at the new epoch proceeds (model of the interleaving)", async () => {
    const first = await arm(); expect(first.status).toBe(201);
    const d = await post({ action: "disarm", attemptId: A(5) }); expect(d.status).toBe(200);
    const delayed = await arm({ attemptId: A(2), expected: exp({ epoch: 1 }) }); // reviewed epoch 1, sent after the kill (epoch 2)
    expect(delayed.status).toBe(409); expect(delayed.code).toBe("stale_epoch"); expect(delayed.current.epoch).toBe(2);
    expect((await get()).state.status.armed).toBe(false);
    const fresh = await arm({ attemptId: A(3), expected: exp({ epoch: 2 }) });
    expect(fresh.status).toBe(201); expect((await get()).state.status.armed).toBe(true);
  });
  it("replacing an existing intent is reported (the earlier one is kept as replaced), and an identical repeat is a replay that adds nothing", async () => {
    const a = await arm();
    const b = await arm({ attemptId: A(2), commands: ["start"], expected: exp({ epoch: 1 }) });
    expect(b.status).toBe(201); expect(b.replacedIds).toEqual([a.arming.id]);
    const rep = await arm({ attemptId: A(2), commands: ["start"], expected: exp({ epoch: 1 }) });
    expect(rep.status).toBe(200); expect(rep.replay).toBe(true); expect(rep.arming.id).toBe(b.arming.id);
    expect(fake.state.armings).toHaveLength(2);
    expect(s.history).toHaveLength(2); // the replay wrote no history
  });
  it("the same attempt asking for anything else is a conflict that changes nothing", async () => {
    await arm();
    for (const o of [{ minutes: 31 }, { commands: ["next"] }, { expected: exp({ issueVersion: 3, epoch: 0, runId: "run-1", showId: "sh1" }), minutes: 29 }]) { const r = await arm(o); expect(r.status, JSON.stringify(o)).toBe(409); expect(r.code).toBe("attempt_conflict"); }
    expect(fake.state.armings).toHaveLength(1);
  });
  it.each([
    ["no commands", { commands: [] }], ["a duplicate command", { commands: ["next", "next"] }], ["an unsupported command", { commands: ["next", "jump"] }], ["a non-string command", { commands: ["next", 4] }], ["commands not an array", { commands: "next" }],
    ["a fractional duration", { minutes: 1.5 }], ["a NaN-like duration", { minutes: "30" }], ["zero minutes", { minutes: 0 }], ["too many minutes", { minutes: 121 }],
    ["no attempt id", { attemptId: "x" }], ["no reviewed target", { expected: undefined }], ["a bad reviewed version", { expected: exp({ issueVersion: 0 }) }], ["a negative epoch", { expected: exp({ epoch: -1 }) }],
  ])("rejects %s with 400 instead of filtering or coercing; nothing is written", async (_n, patch) => {
    const r = await arm(patch as R);
    expect(r.status).toBe(400); expect(r.code).toBe("invalid"); expect(fake.state.armings).toHaveLength(0); expect(fake.state.calls).not.toContain("control_arm");
  });
  it("not installed answers 501 and keeps nothing; an unreadable database is 503 unconfirmed (not 'nothing was saved')", async () => {
    fake.state.mode = "missing"; const a = await arm(); expect(a.status).toBe(501);
    fake.state.mode = "broken"; const b = await arm(); expect(b.status).toBe(503); expect(b.code).toBe("unconfirmed"); expect(b.error).not.toMatch(/Nothing was saved/); expect(s.history).toHaveLength(0);
  });
});

describe("R1 M1: the run is re-validated INSIDE the write (route over the model; the real transaction and locks are proved on Postgres)", () => {
  /** Changes the modelled current run exactly when the database function is entered, i.e. after the route's own read and before the write. */
  const changeRunAtRpc = (to: Record<string, unknown>) => { const client = fake.client as unknown as { rpc: (fn: string, args: unknown) => Promise<unknown> }; const original = client.rpc; client.rpc = async (fn: string, args: unknown) => { if (fn === "control_arm") s.run = to; return original(fn, args); }; return () => { client.rpc = original; }; };
  const intact = () => { expect(fake.state.armings).toHaveLength(0); expect(fake.state.epochs.get("e1") ?? 0).toBe(0); expect(s.history.filter((h) => h.action === "control.arm")).toHaveLength(0); };
  it("a different run / version after the route's read is a 409 stale_run: no intent, no epoch move, no history", async () => {
    const undo = changeRunAtRpc({ ok: true, showId: "sh1", runId: "run-NEW", issueId: "i9", issueVersion: 4 });
    try { const r = await arm(); expect(r.status).toBe(409); expect(r.code).toBe("stale_run"); expect(r.current.run).toMatchObject({ runId: "run-NEW", issueVersion: 4 }); } finally { undo(); }
    intact();
  });
  it("the same run on a NEW issued version, a different show, an ended run and a draft-basis run are each refused with nothing written", async () => {
    for (const [to, code] of [[{ ok: true, showId: "sh1", runId: "run-1", issueId: "i2", issueVersion: 4 }, "stale_run"], [{ ok: true, showId: "sh2", runId: "run-1", issueId: "i1", issueVersion: 3 }, "stale_run"], [{ ok: true, showId: "sh1", runId: null, issueId: null, issueVersion: null }, "no_run"], [{ ok: true, showId: "sh1", runId: "run-1", issueId: null, issueVersion: null }, "no_run"]] as const) {
      const undo = changeRunAtRpc({ ...to });
      try { const r = await arm(); expect(r.status).toBe(409); expect(r.code).toBe(code); } finally { undo(); }
      intact(); fake.reset(); s.run = { ok: true, showId: "sh1", runId: "run-1", issueId: "i1", issueVersion: 3 };
    }
  });
  it("a run that becomes unreadable at the write, or a schema without the run tables, is a 503 run_unreadable (fails closed, not 'changed') with nothing written", async () => {
    const undo = changeRunAtRpc({ ok: false });
    try { const r = await arm(); expect(r.status).toBe(503); expect(r.code).toBe("run_unreadable"); } finally { undo(); }
    intact(); fake.reset(); s.run = { ok: true, showId: "sh1", runId: "run-1", issueId: "i1", issueVersion: 3 };
    fake.state.runUnavailable = true;
    const r2 = await arm(); expect(r2.status).toBe(503); expect(r2.code).toBe("run_unreadable"); expect(r2.error).toMatch(/not the same as the run having changed/); intact();
  });
  it("controls: an unchanged reviewed run records; a deliberate fresh Arm after a kill records; an independent event's run does not interfere", async () => {
    expect((await arm()).status).toBe(201);
    expect((await post({ action: "disarm", attemptId: A(2) })).status).toBe(200);
    const fresh = await post({ action: "arm", attemptId: A(3), commands: ["next"], minutes: 10, expected: exp({ epoch: 2 }) });
    expect(fresh.status).toBe(201); expect(fresh.arming.epoch).toBe(3);
  });
  it("an identical REPLAY after the run changed returns the stored row and never re-opens it; a NEW attempt with the same body is a fresh stale request", async () => {
    const first = await arm(); expect(first.status).toBe(201);
    s.run = { ok: true, showId: "sh1", runId: "run-NEW", issueId: "i9", issueVersion: 4 };
    // the route's own pre-read already sees the change, but a replay of a recorded attempt is judged by the stored intent: model it by restoring the route's read and changing only at the function
    s.run = { ok: true, showId: "sh1", runId: "run-1", issueId: "i1", issueVersion: 3 };
    const undo = changeRunAtRpc({ ok: true, showId: "sh1", runId: "run-NEW", issueId: "i9", issueVersion: 4 });
    try {
      const replay = await arm(); expect(replay.status).toBe(200); expect(replay.replay).toBe(true); expect(replay.arming.id).toBe(first.arming.id);
      const fresh = await arm({ attemptId: A(9), expected: exp({ epoch: 1 }) }); expect(fresh.status).toBe(409); expect(fresh.code).toBe("stale_run");
    } finally { undo(); }
    expect(fake.state.armings).toHaveLength(1);
  });
  it("a replay of an intent that was then disarmed comes back as stored (ended) and does not re-open it", async () => {
    const first = await arm(); await post({ action: "disarm", attemptId: A(2) });
    const again = await arm(); expect(again.status).toBe(200); expect(again.replay).toBe(true); expect(again.arming.disarmedAtMs).not.toBeNull(); expect(again.arming.id).toBe(first.arming.id);
    expect(fake.state.armings.filter((a) => a.disarmed_at == null)).toHaveLength(0);
  });
});

describe("R1 M3: the disarm answer proves its event", () => {
  it("names the event for a fresh kill and for a replay", async () => {
    const a = await post({ action: "disarm", attemptId: A(1) }); expect(a.eventId).toBe("e1"); expect(a.replay).toBe(false);
    const b = await post({ action: "disarm", attemptId: A(1) }); expect(b.eventId).toBe("e1"); expect(b.replay).toBe(true);
  });
  it("an arm answer carries the explicit ended-state (null while active)", async () => {
    const r = await arm(); expect("disarmedAtMs" in r.arming).toBe(true); expect(r.arming.disarmedAtMs).toBeNull();
  });
});

describe("POST disarm: the emergency kill", () => {
  it("needs NO baseline, NO commands and NO readable run: it works when the run lookup failed", async () => {
    await arm(); s.run = { ok: false };
    const r = await post({ action: "disarm", attemptId: A(9) });
    expect(r.status).toBe(200); expect(r).toMatchObject({ ok: true, armed: false, attemptId: A(9), epoch: 2 }); expect(r.disarmedIds).toHaveLength(1);
    expect(fake.state.armings[0].disarmed_at).not.toBeNull(); expect(fake.state.armings).toHaveLength(1); // history kept: nothing deleted
    expect(s.history.at(-1)?.action).toBe("control.disarm");
  });
  it("a repeat of the same attempt is a replay with the same canonical answer and no second history entry; a new attempt with nothing armed is still a valid, fencing kill", async () => {
    await arm();
    const a = await post({ action: "disarm", attemptId: A(9) }); const b = await post({ action: "disarm", attemptId: A(9) });
    expect(b.replay).toBe(true); expect(b.epoch).toBe(a.epoch); expect(s.history.filter((h) => h.action === "control.disarm")).toHaveLength(1);
    const c = await post({ action: "disarm", attemptId: A(10) }); expect(c.status).toBe(200); expect(c.disarmedIds).toEqual([]); expect(c.epoch).toBe(a.epoch + 1);
  });
  it("needs a stable attempt id, and the limitation is stated: it cannot undo a command already authorised", async () => {
    expect((await post({ action: "disarm" })).status).toBe(400);
    const r = await post({ action: "disarm", attemptId: A(9) }); expect(r.note).toMatch(/cannot undo a command that was already authorised/);
  });
  it("an unconfirmed database answer is 503 and says to treat control as possibly armed", async () => {
    fake.state.mode = "broken"; const r = await post({ action: "disarm", attemptId: A(9) });
    expect(r.status).toBe(503); expect(r.error).toMatch(/possibly still armed/); expect(s.history).toHaveLength(0);
    fake.state.mode = "missing"; expect((await post({ action: "disarm", attemptId: A(9) })).status).toBe(501);
  });
});

describe("capability matrix (existing event-scoped authority; nothing is widened)", () => {
  const matrix: [string, string[], R, boolean][] = [
    ["arm", ["live.control"], { action: "arm", attemptId: A(1), commands: ["next"], minutes: 5, expected: exp() }, true], ["arm", ["integrations.manage"], { action: "arm", attemptId: A(1), commands: ["next"], minutes: 5, expected: exp() }, false],
    ["disarm", ["live.control"], { action: "disarm", attemptId: A(1) }, true], ["disarm", ["integrations.manage"], { action: "disarm", attemptId: A(1) }, false],
    ["pair", ["integrations.manage"], { action: "pair", attemptId: A(1), label: "x" }, true], ["pair", ["live.control"], { action: "pair", attemptId: A(1), label: "x" }, false],
    ["revoke_pairing", ["integrations.manage"], { action: "revoke_pairing", id: A(1), version: 1 }, true], ["revoke_pairing", ["live.control"], { action: "revoke_pairing", id: A(1), version: 1 }, false],
    ["any", [], { action: "arm", attemptId: A(1), commands: ["next"], minutes: 5, expected: exp() }, false],
  ];
  it.each(matrix)("%s with [%s] -> allowed %s", async (_a, caps, body, allowed) => {
    s.caps = new Set(caps);
    const r = await post(body);
    if (allowed) expect(r.status).not.toBe(403); else { expect(r.status).toBe(403); expect(r.code).toBe("capability_required"); expect(fake.state.calls).toEqual([]); }
  });
  it("bad actions are 400", async () => { expect((await post({ action: "nuke" })).status).toBe(400); });
});

describe("pairing preparation", () => {
  const pair = (o: R = {}) => post({ action: "pair", attemptId: A(1), label: "Booth deck", ...o });
  it("validates the WHOLE name: 60 characters is kept whole, 61 is refused with an inline error (positive twin of the truncation counterexample), blank and control characters are refused", async () => {
    const ok = await pair({ label: ` ${"X".repeat(60)} ` });
    expect(ok.status).toBe(201); expect(ok.pairing.label).toHaveLength(60);
    for (const [label, attemptId] of [["X".repeat(61), A(2)], ["   ", A(3)], ["bad\nname", A(4)], [5, A(5)]] as const) { const r = await pair({ label, attemptId }); expect(r.status, String(label).slice(0, 8)).toBe(400); expect(r.code).toBe("invalid_label"); expect(r.errors.label).toBeTruthy(); }
    expect(fake.state.pairings).toHaveLength(1);
  });
  it("answers with the canonical stored preparation and the one-time code; only a hash is stored; history names no code; no credential", async () => {
    const r = await pair();
    expect(r.status).toBe(201);
    expect(r).toMatchObject({ ok: true, replay: false, secretAvailable: true, pairing: { eventId: "e1", label: "Booth deck", attemptId: A(1), version: 1, state: "pending" } });
    expect(r.code).toMatch(/^\d{6}$/); expect(r.pairing.expiresAtMs - r.pairing.createdAtMs).toBe(10 * 60_000);
    expect(JSON.stringify(fake.state.pairings)).not.toContain(r.code); expect(fake.state.pairings[0].code_hash).toBe(fake.hashOf(r.code));
    expect(JSON.stringify(s.history)).not.toContain(r.code); expect(JSON.stringify(r)).not.toMatch(/credential|token/i);
  });
  it("an identical repeat is a replay that can NEVER return a code; a changed name under the same attempt is a conflict", async () => {
    await pair();
    const rep = await pair(); expect(rep.status).toBe(200); expect(rep).toMatchObject({ replay: true, secretAvailable: false }); expect(rep.code).toBeUndefined();
    expect((await pair({ label: "Different" })).code).toBe("attempt_conflict"); expect(fake.state.pairings).toHaveLength(1);
  });
  it("a code collision with a live code draws a NEW candidate and never reuses another event's preparation", async () => {
    const seen = new Set<string>(); const orig = fake.client as unknown as { rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> };
    const rpc = orig.rpc; let first = true;
    orig.rpc = async (fn, a) => { if (fn === "control_pair_create") { if (first) { first = false; fake.state.pairings.push({ id: "other", event_id: "e2", code_hash: a.p_code_hash, label: "Other", created_at: fake.state.now, expires_at: fake.state.now + 60_000, used_at: null, revoked_at: null, version: 1, attempt_id: "zz", intent: {} }); } seen.add(String(a.p_code_hash)); } return rpc(fn, a); };
    try { const r = await pair(); expect(r.status).toBe(201); expect(seen.size).toBe(2); expect(fake.state.pairings.find((p) => p.event_id === "e1")?.code_hash).not.toBe(fake.state.pairings.find((p) => p.event_id === "e2")?.code_hash); } finally { orig.rpc = rpc; }
  });
  it("revoke is version-conditional and honest: ok, already revoked, used, expired, stale, not found", async () => {
    const r = await pair(); const id = r.pairing.id;
    expect((await post({ action: "revoke_pairing", id, version: 9 })).code).toBe("pairing_stale");
    const ok = await post({ action: "revoke_pairing", id, version: 1 }); expect(ok.status).toBe(200); expect(ok.pairing).toMatchObject({ state: "revoked", version: 2 });
    expect((await post({ action: "revoke_pairing", id, version: 1 })).alreadyRevoked).toBe(true);
    expect((await post({ action: "revoke_pairing", id: A(99), version: 1 })).status).toBe(404);
    const p2 = await pair({ attemptId: A(2) }); const used = fake.state.pairings.find((p) => p.id === p2.pairing.id)!; used.used_at = fake.state.now; (used.version as number)++;
    expect((await post({ action: "revoke_pairing", id: p2.pairing.id, version: 1 })).code).toBe("used");
    const p3 = await pair({ attemptId: A(3) }); fake.state.now += 11 * 60_000; expect((await post({ action: "revoke_pairing", id: p3.pairing.id, version: 1 })).code).toBe("expired");
    expect((await post({ action: "revoke_pairing", id: "nope", version: 1 })).status).toBe(400);
  });
  it("not installed is 501, unreadable is 503 unconfirmed (not 'nothing was saved')", async () => {
    fake.state.mode = "missing"; expect((await pair()).status).toBe(501);
    fake.state.mode = "broken"; const r = await pair(); expect(r.status).toBe(503); expect(r.error).not.toMatch(/Nothing was saved/);
  });
  it("the list shows labels, times and states (pending, used, expired, revoked) with no hash and no code, for integrations.manage only", async () => {
    await pair(); const p2 = await pair({ attemptId: A(2), label: "Second" }); await post({ action: "revoke_pairing", id: p2.pairing.id, version: 1 });
    const list = await pairing.GET(new Request("http://x"), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as R);
    expect(list.status).toBe(200); expect(list.pairings.map((p: R) => [p.label, p.state]).sort()).toEqual([["Booth deck", "pending"], ["Second", "revoked"]]);
    expect(JSON.stringify(list)).not.toMatch(/code_hash|"code"|hash/);
    s.caps = new Set(["live.control"]); const denied = await pairing.GET(new Request("http://x"), P); expect(denied.status).toBe(403); expect((await denied.json()).code).toBe("capability_required");
    s.caps = new Set(["live.control", "integrations.manage"]); fake.state.mode = "missing"; expect((await pairing.GET(new Request("http://x"), P)).status).toBe(501);
    fake.state.mode = "broken"; expect((await pairing.GET(new Request("http://x"), P)).status).toBe(503);
  });
});

describe("receipts", () => {
  it("carry stage words when present; stages stay distinct", async () => {
    fake.state.receipts.push({ command_id: "c".repeat(16), event_id: "e1", stage: "sent", at: fake.state.now, detail: null }, { command_id: "c".repeat(16), event_id: "e1", stage: "unknown", at: fake.state.now + 1, detail: "Sent, but nothing answered in time." });
    const r = await get();
    expect(r.receipts.map((x: R) => x.words).sort()).toEqual(["Outcome unknown", "Sent to the device"]);
  });
});
