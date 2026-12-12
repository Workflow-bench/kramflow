import { describe, expect, it } from "vitest";
import { observe, parseControlView } from "@/lib/integrations/control-view";

// Remaining-local R1 F3 + Settings 08 D01: nothing is believed about the device-control state unless the whole envelope AND every nested part are well formed, consistent and for THIS event (semantic checks, not only types).
const NOW = 1_800_000_000_000;
const EV = "e1";
const T = (nowMs: number) => ({ ok: true as const, nowMs });
const good = (state: unknown, extra: Record<string, unknown> = {}) => ({ ok: true, eventId: EV, controlEnabled: false, maxMinutes: 120, pairLabelMax: 60, run: { showId: "s1", runId: "r1", issueVersion: 3 }, runReadable: true, now: NOW, state, receipts: [], capabilities: { arm: true, disarm: true, managePairing: true }, ...extra });
const arming = (o: Record<string, unknown> = {}) => ({ id: "a1", eventId: EV, showId: "s1", runId: "r1", issueVersion: 3, commands: ["next"], armedAtMs: NOW - 1_000, expiresAtMs: NOW + 60_000, disarmedAtMs: null, disarmReason: null, epoch: 1, attemptId: "t1", ...o });
const okState = (a: unknown, status: { armed: boolean | null; why: string }, epoch = 1) => ({ enabled: true, ok: true, epoch, arming: a, status });
const parse = (x: unknown) => parseControlView(x, EV);

describe("parseControlView", () => {
  it("accepts the three real states", () => {
    expect(parse(good({ enabled: false }))).toMatchObject({ state: { enabled: false } });
    expect(parse(good({ enabled: true, ok: false }))).toMatchObject({ state: { enabled: true, ok: false } });
    expect(parse(good({ enabled: true, ok: true, epoch: 1, arming: null, status: { armed: false, why: "Not armed." } }))).toMatchObject({ state: { ok: true, arming: null } });
    expect(parse(good({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: true, why: "Armed." } }))).toMatchObject({ state: { ok: true, status: { armed: true } } });
  });
  it("rejects every malformed or incomplete shape instead of repairing it", () => {
    const bad: unknown[] = [null, "x", [], {}, { ok: false }, good(undefined), good(null), good("armed"), good({}), good({ enabled: true }), good({ enabled: true, ok: true }),
      good({ enabled: true, ok: true, epoch: 1, arming: null }), good({ enabled: true, ok: true, status: { armed: false, why: "x" } }), good({ enabled: true, ok: true, epoch: 1, arming: undefined, status: { armed: false, why: "x" } }),
      good({ enabled: true, ok: true, epoch: 1, arming: { runId: "r1" }, status: { armed: true, why: "x" } }), good({ enabled: true, ok: true, epoch: 1, arming: arming({ expiresAtMs: "soon" }), status: { armed: true, why: "x" } }),
      good({ enabled: true, ok: true, epoch: 1, arming: arming({ commands: "next" }), status: { armed: true, why: "x" } }), good({ enabled: true, ok: true, epoch: 1, arming: null, status: { armed: true, why: "x" } }),
      good({ enabled: true, ok: true, epoch: 1, arming: null, status: { armed: "no", why: "x" } }), good({ enabled: true, ok: "yes" }), good({ enabled: "yes" }), good({ enabled: false }, { run: { runId: 5 } }),
      good({ enabled: false }, { receipts: "none" }), good({ enabled: false }, { receipts: [{ commandId: 1 }] }), good({ enabled: false }, { maxMinutes: "120" }), good({ enabled: false }, { now: null }), good({ enabled: false }, { runReadable: "yes" })];
    for (const b of bad) expect(parse(b), JSON.stringify(b)).toBeNull();
  });
});

describe("observe: only a valid readable state with nothing armed may say 'not armed'", () => {
  const v = (state: unknown) => parse(good(state));
  it("unreadable, not installed and malformed are unresolved, never 'nothing armed'", () => {
    expect(observe(null, T(NOW)).kind).toBe("unresolved");
    expect(observe(v({ enabled: false }), T(NOW)).kind).toBe("unresolved");
    expect(observe(v({ enabled: true, ok: false }), T(NOW)).kind).toBe("unresolved");
    expect(observe(parse(good({ enabled: true, ok: true, epoch: 1 })), T(NOW)).kind).toBe("unresolved");
  });
  it("valid armed / unarmed / disarmed / expired", () => {
    expect(observe(v({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: true, why: "Armed." } }), T(NOW))).toMatchObject({ kind: "armed" });
    expect(observe(v({ enabled: true, ok: true, epoch: 1, arming: null, status: { armed: false, why: "Not armed." } }), T(NOW))).toMatchObject({ kind: "not-armed" });
    expect(observe(v({ enabled: true, ok: true, epoch: 1, arming: arming({ disarmedAtMs: NOW - 1 }), status: { armed: false, why: "Disarmed." } }), T(NOW)).kind).toBe("not-armed");
    expect(observe(v({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: true, why: "Armed." } }), T(NOW + 61_000))).toMatchObject({ kind: "not-armed", why: expect.stringContaining("expired") });
    expect(observe(v({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: false, why: "The run changed since it was armed. Arm again." } }), T(NOW))).toMatchObject({ kind: "not-armed" });
  });
});

import { anchorFrom, FRESH_MS, trustedNow, WALL_SLACK_MS } from "@/lib/integrations/control-clock";
describe("R2: expiry is judged in server time, never the raw device clock", () => {
  const armedView = () => parse(good({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: true, why: "Armed." } }))!; // armed, 60 s left at server time NOW
  /** A device whose wall clock is `skew` ms off the server's: the anchor is taken at the read, the monotonic clock is untouched by the skew. */
  const at = (skew: number, elapsedMono: number, wallJump = 0) => trustedNow(anchorFrom(NOW, 1_000, NOW + skew), 1_000 + elapsedMono, NOW + skew + elapsedMono + wallJump);
  it("a device clock +120 s or -120 s off the server's does NOT change an answer that says armed with 60 s left", () => {
    for (const skew of [120_000, -120_000, 3_600_000, -3_600_000]) {
      const t = at(skew, 0);
      expect(t, String(skew)).toEqual({ ok: true, nowMs: NOW });
      expect(observe(armedView(), t), String(skew)).toMatchObject({ kind: "armed" });
    }
  });
  it("genuine expiry: monotonic time passing (wall in step) moves server-now past the expiry", () => {
    expect(observe(armedView(), at(120_000, 59_000))).toMatchObject({ kind: "armed" });
    expect(observe(armedView(), at(120_000, 61_000))).toMatchObject({ kind: "not-armed", why: expect.stringContaining("expired") });
    expect(observe(armedView(), at(-120_000, 61_000))).toMatchObject({ kind: "not-armed", why: expect.stringContaining("expired") });
  });
  it("a wall-clock jump (or sleep) after the read makes expiry UNCHECKABLE, never expired and never armed", () => {
    for (const jump of [120_000, -120_000, 3_600_000, WALL_SLACK_MS + 1]) {
      const t = at(0, 10_000, jump);
      expect(t, String(jump)).toMatchObject({ ok: false, why: "wall-clock-changed" });
      const o = observe(armedView(), t);
      expect(o.kind).toBe("unresolved");
      expect(o).toMatchObject({ why: expect.stringContaining("can't be checked") });
    }
    expect(at(0, 10_000, WALL_SLACK_MS - 1).ok).toBe(true); // ordinary jitter is tolerated
  });
  it("a read that is too old, no anchor yet, or a timer that went backwards: uncheckable", () => {
    expect(at(0, FRESH_MS + 1)).toMatchObject({ ok: false, why: "stale" });
    expect(at(0, FRESH_MS).ok).toBe(true);
    expect(trustedNow(null, 5, 5)).toMatchObject({ ok: false, why: "stale" });
    expect(trustedNow(anchorFrom(NOW, 5_000, NOW), 4_000, NOW - 1_000)).toMatchObject({ ok: false, why: "monotonic-went-backwards" });
    expect(observe(armedView(), { ok: false, why: "stale" }).kind).toBe("unresolved");
  });
  it("recovery: a fresh valid read re-anchors and the answer is armed again", () => {
    const bad = at(0, 10_000, 3_600_000);
    expect(observe(armedView(), bad).kind).toBe("unresolved");
    const fresh = trustedNow(anchorFrom(NOW + 5_000, 50_000, NOW + 3_600_000 + 50_000), 50_000, NOW + 3_600_000 + 50_000);
    expect(fresh).toEqual({ ok: true, nowMs: NOW + 5_000 });
  });
  it("states that need no time (nothing armed, disarmed, the server's own not-armed judgement) are still reported without trusted time; unreadable stays unresolved", () => {
    const none = { ok: false as const, why: "stale" as const };
    expect(observe(parse(good({ enabled: true, ok: true, epoch: 1, arming: null, status: { armed: false, why: "Not armed." } })), none).kind).toBe("not-armed");
    expect(observe(parse(good({ enabled: true, ok: true, epoch: 1, arming: arming({ disarmedAtMs: NOW - 1 }), status: { armed: false, why: "Disarmed." } })), none).kind).toBe("not-armed");
    expect(observe(parse(good({ enabled: true, ok: true, epoch: 1, arming: arming(), status: { armed: false, why: "The arming expired. Arm again." } })), none)).toMatchObject({ kind: "not-armed", why: "The arming expired. Arm again." });
    expect(observe(parse(good({ enabled: true, ok: false })), T(NOW)).kind).toBe("unresolved");
  });
});


describe("Settings 08 D01: semantic validation, not only primitive types", () => {
  const withArming = (a: Record<string, unknown>, status: { armed: boolean | null; why: string } = { armed: true, why: "Armed." }) => parse(good(okState(arming(a), status)));
  it("accepts a fully consistent armed view and the unknown (unreadable-run) view", () => {
    expect(withArming({})).toMatchObject({ state: { ok: true, epoch: 1, arming: { id: "a1", runId: "r1", issueVersion: 3 } } });
    expect(parse(good(okState(arming(), { armed: null, why: "The running show couldn't be read." }), { run: null, runReadable: false }))).toMatchObject({ state: { status: { armed: null } } });
  });
  it.each([
    ["an empty arming id", { id: " " }], ["an empty run id", { runId: "" }], ["issue version 0", { issueVersion: 0 }], ["a fractional version", { issueVersion: 1.5 }], ["a negative version", { issueVersion: -2 }],
    ["no commands", { commands: [] }], ["a duplicate command", { commands: ["next", "next"] }], ["an unsupported command", { commands: ["jump"] }], ["a non-string command", { commands: [1] }],
    ["an expiry before the arm time", { expiresAtMs: NOW - 5_000 }], ["a NaN expiry", { expiresAtMs: Number.NaN }], ["an infinite arm time", { armedAtMs: Infinity }], ["another event's arming", { eventId: "e2" }],
    ["a bad disarm reason", { disarmReason: "whenever" }], ["a fractional epoch", { epoch: 1.5 }],
  ])("rejects %s", (_n, patch) => { expect(withArming(patch as Record<string, unknown>)).toBeNull(); });
  it("rejects an answer for another event, a run with an unreadable lookup, contradictory flags and unknown stages", () => {
    expect(parseControlView(good(okState(null, { armed: false, why: "Not armed." })), "e2")).toBeNull();
    expect(parse(good(okState(null, { armed: false, why: "Not armed." }), { run: null, runReadable: false }))).not.toBeNull(); // no run known, and said so
    expect(parse(good(okState(null, { armed: false, why: "x" }), { run: { showId: "s", runId: "r", issueVersion: 1 }, runReadable: false }))).toBeNull(); // a run cannot be known from an unreadable lookup
    expect(parse(good(okState(null, { armed: null, why: "x" })))).toBeNull(); // unknown with nothing stored
    expect(parse(good(okState(arming(), { armed: null, why: "x" })))).toBeNull(); // unknown while the run IS readable
    expect(parse(good(okState(arming({ disarmedAtMs: NOW - 1 }), { armed: true, why: "x" })))).toBeNull(); // a disarmed record cannot be armed
    expect(parse(good(okState(null, { armed: false, why: "x" }), { receipts: [{ commandId: "c1", stage: "teleported", atMs: NOW }] }))).toBeNull();
    expect(parse(good(okState(null, { armed: false, why: "x" }), { receipts: [{ commandId: "", stage: "sent", atMs: NOW }] }))).toBeNull();
    expect(parse(good(okState(null, { armed: false, why: "x" }), { receipts: [{ commandId: "c1", stage: "sent", atMs: 0 }] }))).toBeNull();
  });
  it("requires explicit capabilities, a finite positive server time and a positive label limit; null and missing stay distinct", () => {
    for (const extra of [{ capabilities: undefined }, { capabilities: { arm: true } }, { now: 0 }, { now: Number.NaN }, { pairLabelMax: 0 }, { maxMinutes: 0 }, { eventId: undefined }]) expect(parse(good(okState(null, { armed: false, why: "x" }), extra)), JSON.stringify(extra)).toBeNull();
    expect(parse(good(okState(null, { armed: false, why: "x" }), { run: undefined }))).toBeNull(); // missing run is not null
    expect(parse(good(okState(null, { armed: false, why: "x" }), { receipts: undefined }))).toBeNull(); // missing receipts is not null
  });
  it("an unreadable-run status is UNRESOLVED for a check, never 'not armed' and never 'the run changed'", () => {
    const v = parse(good(okState(arming(), { armed: null, why: "The running show couldn't be read, so it isn't known whether this intent still applies." }), { run: null, runReadable: false }));
    const o = observe(v, T(NOW));
    expect(o.kind).toBe("unresolved");
    expect(JSON.stringify(o)).not.toMatch(/run changed/);
  });
});
