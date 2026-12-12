import { describe, expect, it } from "vitest";
import { claimDetail, deriveAuthority, deviceLabel, deviceOf, holderFromLog, leaseHealth, pendingRequest, STALE_AFTER_MS, type AuthorityInput } from "./control-authority";

const NOW = Date.parse("2026-10-26T12:00:00Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const base = (over: Partial<AuthorityInput> = {}): AuthorityInput => ({
  role: "owner", clientId: "op-me11111", known: true, controllerId: null, claimedAt: null, now: NOW, holder: { name: null, bound: false }, request: null, ...over,
});

describe("lease health", () => {
  it("is healthy under 30 s, late from 30 s, stale from 45 s (the server's own abandonment point)", () => {
    expect(leaseHealth(0)).toBe("healthy");
    expect(leaseHealth(29_999)).toBe("healthy");
    expect(leaseHealth(30_000)).toBe("late");
    expect(leaseHealth(STALE_AFTER_MS - 1)).toBe("late");
    expect(leaseHealth(STALE_AFTER_MS)).toBe("stale");
  });
});

describe("what the screen says about authority", () => {
  it("below owner it can only be read-only", () => {
    expect(deriveAuthority(base({ role: "editor", controllerId: "op-x", claimedAt: ago(1) }))).toEqual({ kind: "read-only", role: "editor" });
  });
  it("unknown is not healthy: loading, a down realtime link, and a bad timestamp all say unknown", () => {
    expect(deriveAuthority(base({ known: false, unknownReason: "disconnected", controllerId: "op-me11111", claimedAt: ago(1) }))).toEqual({ kind: "unknown", reason: "disconnected" });
    expect(deriveAuthority(base({ known: false }))).toEqual({ kind: "unknown", reason: "loading" });
    expect(deriveAuthority(base({ controllerId: "op-x", claimedAt: "not a date" }))).toEqual({ kind: "unknown", reason: "loading" });
  });
  it("nobody, and an abandoned lease of my own, both read as nobody", () => {
    expect(deriveAuthority(base())).toEqual({ kind: "none" });
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(60) }))).toEqual({ kind: "none" });
  });
  it("mine: shows renewal age, and a pending request from someone else", () => {
    const req = { fromClientId: "op-other22", name: "Priya", at: ago(5) };
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(12), request: req }))).toEqual({ kind: "mine", health: "healthy", ageSeconds: 12, expiresInSeconds: 33, request: req }); // 45 s lease, 12 s old: lapses in 33 s
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(35) }))).toMatchObject({ kind: "mine", health: "late" }); // my own renewals are late: say so
  });
  it("my own request for control is never shown to me as someone else's request", () => {
    const mine = { fromClientId: "op-me11111", name: "Me", at: ago(2) };
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(1), request: mine }))).toMatchObject({ kind: "mine", request: null });
  });
  it("another holder: device label is shown, the name only when bound, health follows the heartbeat", () => {
    const named = deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(3), holder: { name: "Ravi", bound: true } }));
    expect(named).toMatchObject({ kind: "other", holderLabel: "Ravi", deviceLabel: "device abc123", nameBound: true, health: "healthy", claimableWithoutForce: false });
    const unbound = deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(3), holder: { name: "Someone Else", bound: false } }));
    expect(unbound).toMatchObject({ kind: "other", holderLabel: "Another operator", nameBound: false }); // a name not tied to this device is never shown
    expect(JSON.stringify(unbound)).not.toContain("Someone Else");
  });
  it("another holder with a stale lease can be claimed without force; a late one cannot", () => {
    expect(deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(50) }))).toMatchObject({ kind: "other", health: "stale", claimableWithoutForce: true });
    expect(deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(40) }))).toMatchObject({ kind: "other", health: "late", claimableWithoutForce: false });
  });
  it("a server clock ahead of this tab moves the age, so a skewed laptop clock does not hide a stale lease", () => {
    const v = deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(10), clockOffsetMs: 40_000 }));
    expect(v).toMatchObject({ kind: "other", health: "stale" });
  });
  it("never reports another operator's name as my authority", () => {
    const v = deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(1), holder: { name: "Ravi", bound: false } }));
    expect(v.kind).toBe("mine");
    expect(JSON.stringify(v)).not.toContain("Ravi");
  });
});

describe("claim records", () => {
  it("round-trip the device marker, and carry the previous holder and the reason of a takeover", () => {
    const d = claimDetail("Took control", "op-me11111", { from: "op-abc1234", reason: "Tablet died" });
    expect(d).toBe("Took control, from device abc123, reason: Tablet died [device op-me11111]");
    expect(deviceOf(d)).toBe("op-me11111");
    expect(deviceOf("Took control")).toBeNull(); // older rows cannot be tied to a device
    expect(deviceLabel("op-abc1234xyz")).toBe("device abc123");
  });
  it("a name is shown only when the newest lease-starting row names the current device", () => {
    const rows = [
      { action: "claimControl", detail: claimDetail("Took control", "op-abc1234"), actor_name: "Ravi" },
      { action: "claimControl", detail: claimDetail("Took control", "op-old0000"), actor_name: "Priya" },
    ];
    expect(holderFromLog(rows, "op-abc1234")).toEqual({ name: "Ravi", bound: true });
    expect(holderFromLog(rows, "op-zzz9999")).toEqual({ name: null, bound: false }); // not in the log: unbound, not Ravi
    expect(holderFromLog([{ action: "claimControl", detail: "Took control", actor_name: "Ravi" }], "op-abc1234")).toEqual({ name: null, bound: false }); // an unmarked (older) row proves nothing
  });
  it("after a handoff the new holder's name comes from that device's own earlier request, never from the giver", () => {
    const rows = [
      { action: "handoffControl", detail: "Handed control to device xyz999 [device op-giver11] [to op-xyz9999]", actor_name: "Giver" },
      { action: "requestControl", detail: "Asked for control [device op-xyz9999]", actor_name: "Taker" },
      { action: "claimControl", detail: claimDetail("Took control", "op-giver11"), actor_name: "Giver" },
    ];
    expect(holderFromLog(rows, "op-xyz9999")).toEqual({ name: "Taker", bound: true });
    expect(holderFromLog([rows[0]], "op-xyz9999")).toEqual({ name: null, bound: true }); // device known, person not
  });
  it("a request is pending only until a claim, handoff or release row supersedes it, and not after five minutes", () => {
    const req = { action: "requestControl", detail: "Asked for control [device op-xyz9999]", actor_name: "Taker", created_at: ago(30) };
    expect(pendingRequest([req], NOW)).toEqual({ fromClientId: "op-xyz9999", name: "Taker", at: req.created_at });
    expect(pendingRequest([{ action: "handoffControl", detail: "", actor_name: null, created_at: ago(5) }, req], NOW)).toBeNull();
    expect(pendingRequest([{ action: "releaseControl", detail: "", actor_name: null, created_at: ago(5) }, req], NOW)).toBeNull();
    expect(pendingRequest([{ ...req, created_at: ago(400) }], NOW)).toBeNull();
    expect(pendingRequest([{ ...req, detail: "Asked for control" }], NOW)).toBeNull(); // no device, no request
  });
});

describe("R1/F3: an untrusted clock never produces a verdict about the lease", () => {
  it("clockTrusted=false: no age, no health, never claimable-without-force, for both holders", () => {
    const other = deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(60), clockTrusted: false }));
    expect(other).toMatchObject({ kind: "other", health: "unverified", ageSeconds: null, claimableWithoutForce: false });
    const mine = deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(60), clockTrusted: false }));
    expect(mine).toMatchObject({ kind: "mine", health: "unverified", ageSeconds: null }); // not "nobody", not "healthy"
  });
  it("a trusted clock is judged exactly as before, in both skew directions (the server-aligned 'now' is what is passed)", () => {
    const lease = ago(60);
    // device 120 s behind: the hook passes the reference-clock now (server time), not raw device time
    expect(deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: lease, now: NOW, clockTrusted: true }))).toMatchObject({ health: "stale", ageSeconds: 60 });
    expect(deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(10), now: NOW, clockTrusted: true }))).toMatchObject({ health: "healthy", ageSeconds: 10 });
  });
  it("a non-finite time is unknown, not zero", () => {
    expect(deriveAuthority(base({ controllerId: "op-abc1234", claimedAt: ago(5), now: NaN }))).toEqual({ kind: "unknown", reason: "loading" });
  });
});

describe("lease expiry and who may drive (KF-130)", () => {
  it("says when the lease lapses without renewal, for the holder and for a watcher, and not at all when the clock cannot be trusted", () => {
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(40) }))).toMatchObject({ kind: "mine", expiresInSeconds: 5 });
    expect(deriveAuthority(base({ controllerId: "op-other99", claimedAt: ago(10) }))).toMatchObject({ kind: "other", expiresInSeconds: 35 });
    expect(deriveAuthority(base({ controllerId: "op-me11111", claimedAt: ago(10), clockTrusted: false }))).toMatchObject({ kind: "mine", expiresInSeconds: null });
  });
  it("capability, not the stored role, decides whether this person is a watcher: a caller who is not the owner can drive; an owner told canDrive=false cannot", () => {
    expect(deriveAuthority(base({ role: "viewer", canDrive: true, controllerId: null, claimedAt: null }))).toEqual({ kind: "none" });
    expect(deriveAuthority(base({ role: "owner", canDrive: false }))).toMatchObject({ kind: "read-only" });
  });
});
