import { describe, expect, it } from "vitest";
import { ackArm, ackDisarm, ackPair, ackRevokePairing, parsePairing, parsePairingsRead, type ArmSent } from "./control-contract";
import { validateArmRequest, validatePairLabel, armingStatus, newPairing } from "./control";
import { addPairReveal, controlRefusalText, type PairReveal } from "@/components/forms/use-device-control";

// Settings 08 D02/D04: strict canonical acknowledgements. A bare boolean, another event's row, a different attempt, other commands, a different lifetime or an unproven epoch is NEVER success. Synthetic ids and codes only.
const EV = "e1", ATT = "11111111-1111-4111-8111-111111111111", PID = "22222222-2222-4222-8222-222222222222";
const sent: ArmSent = { eventId: EV, attemptId: ATT, commands: ["next", "hold"], minutes: 30, expected: { showId: "s1", runId: "r1", issueVersion: 3, epoch: 4 } };
const arming = (o: Record<string, unknown> = {}) => ({ id: "a1", eventId: EV, showId: "s1", runId: "r1", issueVersion: 3, commands: ["hold", "next"], armedAtMs: 1_000_000, expiresAtMs: 1_000_000 + 30 * 60_000, disarmedAtMs: null, disarmReason: null, epoch: 5, attemptId: ATT, ...o });
const armBody = (o: Record<string, unknown> = {}, a: Record<string, unknown> = {}) => ({ ok: true, armed: true, replay: false, arming: arming(a), epoch: 5, ...o });

describe("ackArm", () => {
  it("accepts the stored row for exactly this event, attempt, reviewed target, commands (any order), lifetime and epoch", () => {
    expect(ackArm(armBody(), sent)).toMatchObject({ ok: true, replay: false, arming: { id: "a1", epoch: 5 } });
    expect(ackArm(armBody({ replay: true, epoch: 9 }), sent)).toMatchObject({ ok: true, replay: true });
  });
  it.each([
    ["a bare boolean", { ok: true, armed: true }], ["armed:false", armBody({ armed: false })], ["no arming", { ok: true, armed: true, epoch: 5 }], ["ok:false", armBody({ ok: false })],
  ])("refuses %s", (_n, body) => { expect(ackArm(body, sent).ok).toBe(false); });
  it.each([
    ["another event's row", { eventId: "e2" }], ["another attempt", { attemptId: "other" }], ["another show", { showId: "s2" }], ["another run", { runId: "r2" }], ["another version", { issueVersion: 4 }],
    ["fewer commands", { commands: ["next"] }], ["extra commands", { commands: ["hold", "next", "start"] }], ["a longer lifetime", { expiresAtMs: 1_000_000 + 31 * 60_000 }], ["a shorter lifetime", { expiresAtMs: 1_000_000 + 29 * 60_000 }],
    ["an epoch that is not one after the reviewed one", { epoch: 4 }], ["a future epoch", { epoch: 6 }], ["a missing id", { id: "" }], ["a NaN time", { armedAtMs: Number.NaN }],
  ])("refuses %s", (_n, patch) => { expect(ackArm(armBody({}, patch), sent).ok).toBe(false); });
  it("the answer's current epoch must not be older than the one the row proves", () => { expect(ackArm(armBody({ epoch: 4 }), sent).ok).toBe(false); });

  // R1 / M3: the ended-state is required evidence. Absent is neither active nor ended and is never repaired to null.
  const without = (k: string) => { const a = arming() as Record<string, unknown>; delete a[k]; return { ok: true, armed: true, replay: false, arming: a, epoch: 5 }; };
  it("a row WITHOUT disarmedAtMs is refused (missing is not proof of an active intent)", () => {
    expect(ackArm(without("disarmedAtMs"), sent).ok).toBe(false);
    expect(ackArm(armBody({}, { disarmedAtMs: undefined }), sent).ok).toBe(false);
    expect(ackArm({ ...without("disarmedAtMs"), replay: true }, sent).ok).toBe(false);
  });
  it("an explicit null is an active candidate; an explicit time is a historical ended row, only for a replay", () => {
    expect(ackArm(armBody({}, { disarmedAtMs: null }), sent)).toMatchObject({ ok: true, arming: { disarmedAtMs: null } });
    expect(ackArm(armBody({ replay: true }, { disarmedAtMs: 1_500_000, disarmReason: "replaced" }), sent)).toMatchObject({ ok: true, replay: true, arming: { disarmedAtMs: 1_500_000 } });
    expect(ackArm(armBody({ replay: false }, { disarmedAtMs: 1_500_000 }), sent).ok).toBe(false); // a fresh answer is the row as just written: it cannot already be ended
  });
  it.each([["a string", "2026-11-20"], ["NaN", Number.NaN], ["a boolean", false], ["an object", {}]])("a disarmedAtMs that is %s is refused", (_n, v) => { expect(ackArm(armBody({ replay: true }, { disarmedAtMs: v }), sent).ok).toBe(false); });
});

describe("ackDisarm", () => {
  const ok = { ok: true, armed: false, replay: false, eventId: EV, attemptId: ATT, epoch: 5, disarmedIds: ["a1"] };
  const S = (o: Record<string, unknown> = {}) => ({ eventId: EV, attemptId: ATT, viewedEpoch: 4 as number | null, ...o });
  it("accepts the canonical answer for THIS attempt after the epoch the page read", () => {
    expect(ackDisarm(ok, S())).toMatchObject({ ok: true, epoch: 5, disarmedIds: ["a1"] });
    expect(ackDisarm(ok, S({ viewedEpoch: null })).ok).toBe(true); // a failed read: no viewed epoch needed
    expect(ackDisarm({ ...ok, replay: true }, S())).toMatchObject({ replay: true });
  });
  it.each([["a bare boolean", { ok: true, armed: false }], ["armed:true", { ...ok, armed: true }], ["another attempt", { ...ok, attemptId: "x" }], ["no epoch", { ...ok, epoch: undefined }], ["a non-array id list", { ...ok, disarmedIds: "a1" }], ["an epoch not after the viewed one", { ...ok, epoch: 4 }]])("refuses %s", (_n, body) => {
    expect(ackDisarm(body, S()).ok).toBe(false);
  });
  // R1 / M3: the answer must carry the event it was made for; fresh and replay alike. Empty disarmedIds (nothing needed ending) stays a genuine success.
  it.each([["another event", { eventId: "e-other" }], ["no event proof", { eventId: undefined }], ["a non-string event", { eventId: 7 }], ["an empty event", { eventId: "" }]])("refuses an answer with %s (fresh and replay)", (_n, patch) => {
    expect(ackDisarm({ ...ok, ...patch }, S()).ok).toBe(false);
    expect(ackDisarm({ ...ok, ...patch, replay: true }, S()).ok).toBe(false);
  });
  it("an answer for the right event with no intent to end is still a confirmed kill", () => {
    expect(ackDisarm({ ...ok, disarmedIds: [] }, S())).toMatchObject({ ok: true, disarmedIds: [] });
    expect(ackDisarm({ ...ok, disarmedIds: [], replay: true }, S({ viewedEpoch: null }))).toMatchObject({ ok: true, replay: true });
  });
});

const pairing = (o: Record<string, unknown> = {}) => ({ id: PID, eventId: EV, label: "Booth deck", createdAtMs: 5_000_000, expiresAtMs: 5_000_000 + 10 * 60_000, usedAtMs: null, revokedAtMs: null, version: 1, attemptId: ATT, state: "pending", ...o });
describe("ackPair", () => {
  const body = (o: Record<string, unknown> = {}, p: Record<string, unknown> = {}) => ({ ok: true, replay: false, secretAvailable: true, pairing: pairing(p), code: "482731", ...o });
  const s = { eventId: EV, attemptId: ATT, label: "Booth deck" };
  it("a fresh answer carries the code once; a replay never does", () => {
    expect(ackPair(body(), s)).toMatchObject({ ok: true, code: "482731", replay: false });
    expect(ackPair({ ok: true, replay: true, secretAvailable: false, pairing: pairing() }, s)).toMatchObject({ ok: true, code: null, replay: true });
    expect(ackPair({ ok: true, replay: true, pairing: pairing(), code: "482731" }, s).ok).toBe(false); // a replay that carries a code is contradictory
  });
  it.each([["a bare code (the old shape)", { ok: true, code: "482731", expiresAtMs: 1 }], ["no code", body({ code: undefined })], ["a 5-digit code", body({ code: "48273" })], ["a letter code", body({ code: "48273a" })],
    ["secretAvailable false", body({ secretAvailable: false })]])("refuses %s", (_n, b) => { expect(ackPair(b, s).ok).toBe(false); });
  it.each([["another event", { eventId: "e2" }], ["another attempt", { attemptId: "x" }], ["a different (truncated) name", { label: "Booth dec" }], ["another lifetime", { expiresAtMs: 5_000_000 + 11 * 60_000 }], ["version 2", { version: 2 }], ["a used state", { state: "used", usedAtMs: 5_000_001 }]])("refuses a stored row with %s", (_n, p) => { expect(ackPair(body({}, p), s).ok).toBe(false); });
});

describe("ackRevokePairing and the list parser", () => {
  const rev = (o: Record<string, unknown> = {}) => pairing({ state: "revoked", revokedAtMs: 6_000_000, version: 2, ...o });
  it("accepts a revoked row at version+1 or an honest already-revoked; refuses others", () => {
    expect(ackRevokePairing({ ok: true, pairing: rev() }, { eventId: EV, id: PID, version: 1 })).toMatchObject({ ok: true, already: false });
    expect(ackRevokePairing({ ok: true, alreadyRevoked: true, pairing: rev({ version: 4 }) }, { eventId: EV, id: PID, version: 1 })).toMatchObject({ ok: true, already: true });
    for (const b of [{ ok: true }, { ok: true, pairing: pairing() }, { ok: true, pairing: rev({ version: 5 }) }, { ok: true, pairing: rev({ id: "33333333-3333-4333-8333-333333333333" }) }, { ok: true, pairing: rev({ eventId: "e2" }) }, { ok: true, pairing: rev({ usedAtMs: 1 }) }]) expect(ackRevokePairing(b, { eventId: EV, id: PID, version: 1 }).ok).toBe(false);
  });
  it("parses a list with explicit states and refuses malformed ones", () => {
    expect(parsePairingsRead({ ok: true, eventId: EV, now: 7_000_000, pairings: [pairing(), pairing({ id: "33333333-3333-4333-8333-333333333333", state: "used", usedAtMs: 5_100_000, version: 2 })] }, EV)).toMatchObject({ kind: "ready" });
    expect(parsePairingsRead({ ok: false, code: "disabled" }, EV)).toEqual({ kind: "off" });
    for (const b of [{ ok: true, eventId: "e2", now: 1, pairings: [] }, { ok: true, eventId: EV, now: 1, pairings: {} }, { ok: true, eventId: EV, pairings: [] }, { ok: true, eventId: EV, now: 1, pairings: [pairing(), pairing()] },
      { ok: true, eventId: EV, now: 1, pairings: [pairing({ label: "" })] }, { ok: true, eventId: EV, now: 1, pairings: [pairing({ state: "weird" })] }, { ok: true, eventId: EV, now: 1, pairings: [pairing({ state: "used" })] }, { ok: true, eventId: EV, now: 1, pairings: [pairing({ id: "x" })] }, null, "x"]) expect(parsePairingsRead(b, EV), JSON.stringify(b)).toBeNull();
    expect(parsePairing(pairing({ expiresAtMs: 4_000_000 }), EV)).toBeNull();
  });
});

describe("request validation: nothing is filtered or coerced", () => {
  const body = (o: Record<string, unknown> = {}) => ({ action: "arm", attemptId: ATT, commands: ["next"], minutes: 30, expected: { showId: "s", runId: "r", issueVersion: 1, epoch: 0 }, ...o });
  it("accepts a whole request and rejects each defect by field", () => {
    expect(validateArmRequest(body())).toMatchObject({ ok: true });
    for (const [patch, field] of [[{ commands: [] }, "commands"], [{ commands: ["next", "next"] }, "commands"], [{ commands: ["next", "x"] }, "commands"], [{ minutes: 0.5 }, "minutes"], [{ minutes: 121 }, "minutes"], [{ minutes: "5" }, "minutes"], [{ attemptId: "x" }, "attemptId"], [{ expected: null }, "expected"]] as const) {
      const r = validateArmRequest(body(patch)); expect(r.ok, JSON.stringify(patch)).toBe(false); if (!r.ok) expect(r.field).toBe(field);
    }
    expect(validateArmRequest(null).ok).toBe(false);
  });
  it("pair names: the whole value is trimmed and counted in characters; 60 is whole, 61 is refused (emoji count as one)", () => {
    expect(validatePairLabel("  Booth  ")).toEqual({ ok: true, value: "Booth" });
    expect(validatePairLabel("é".repeat(60)).ok).toBe(true); expect(validatePairLabel("😀".repeat(60)).ok).toBe(true);
    const long = validatePairLabel("X".repeat(61)); expect(long.ok).toBe(false); if (!long.ok) expect(long.error).toMatch(/at most 60.*61/);
    for (const v of ["", "   ", "a\nb", "a\u0000b", 5, null]) expect(validatePairLabel(v).ok).toBe(false);
  });
  it("codes are six digits, and the status is unknown (never 'changed') when the run can't be read", () => {
    for (let i = 0; i < 50; i++) expect(newPairing(0).code).toMatch(/^\d{6}$/);
    const a = { id: "a", runId: "r1", issueVersion: 3, commands: ["next" as const], armedBy: "u", armedAtMs: 0, expiresAtMs: 10_000, disarmedAtMs: null };
    expect(armingStatus(a, { runKnown: false, runId: null, issueVersion: null, nowMs: 1 })).toMatchObject({ armed: null });
    expect(armingStatus(a, { runKnown: true, runId: "r2", issueVersion: 3, nowMs: 1 }).why).toMatch(/run changed/);
    expect(armingStatus(a, { runKnown: false, runId: null, issueVersion: null, nowMs: 10_001 }).why).toMatch(/expired/);
  });
});

describe("one-time pairing codes: held results and refusal wording", () => {
  const mk = (pairingId: string, label: string): Omit<PairReveal, "id"> => ({ pairingId, label, code: `48${pairingId}`.slice(0, 6), masked: true, copy: "none", closing: false, expiresAtMs: 1 });
  it("a later result goes BEHIND the visible one and a repeat of a held pairing cannot overwrite it", () => {
    let l: PairReveal[] = []; l = addPairReveal(l, mk("1111", "First")); const first = l[0].id; l = addPairReveal(l, mk("2222", "Second")); l = addPairReveal(l, { ...mk("1111", "First"), code: "999999" });
    expect(l.map((r) => r.label)).toEqual(["First", "Second"]); expect(l[0].id).toBe(first); expect(l[0].code).not.toBe("999999"); expect(new Set(l.map((r) => r.id)).size).toBe(2);
  });
  it("refusals say what THIS request did and never claim a global state", () => {
    for (const op of ["arm", "disarm", "pair", "revoke"] as const) for (const code of ["stale_run", "stale_epoch", "no_run", "run_unreadable", "pairing_stale", "used", "expired", "revoked", "pairing_not_found", undefined]) {
      const t = controlRefusalText(op, { message: "Server says no.", code }); expect(t, `${op} ${code}`).not.toMatch(/disarmed forever|nothing is armed|is not armed/i);
    }
    expect(controlRefusalText("arm", { message: "x", code: "run_unreadable" })).toMatch(/not the same as the run having changed/);
    expect(controlRefusalText("disarm", { message: "x" })).toMatch(/did not confirm a disarm/);
    expect(controlRefusalText("arm", { message: "x", code: "stale_epoch" })).toMatch(/Nothing was recorded/);
  });
});
