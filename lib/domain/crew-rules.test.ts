import { describe, expect, it } from "vitest";
import { acceptCheck, availabilityFor, credentialCheck, effectiveOfferState, fatigueSignals, findConflicts, recoveryOptions, seatsLeft, win, type Offer } from "./crew-rules";

const t = (h: number, m = 0, day = 1) => Date.parse(`2026-11-0${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
const iso = (ms: number) => new Date(ms).toISOString();
const W = (a: number, b: number) => ({ start: a, end: b });

describe("availability (KF-178)", () => {
  const rec = (s: string, from: number, to: number) => ({ person: "Ana", from: iso(from), to: iso(to), status: s as "available" });
  it("unknown is not available", () => {
    expect(availabilityFor("Ana", W(t(9), t(12)), []).status).toBe("unknown");
  });
  it("covering availability is available; partial coverage is unknown", () => {
    expect(availabilityFor("ana", W(t(9), t(12)), [rec("available", t(8), t(17))]).status).toBe("available");
    expect(availabilityFor("Ana", W(t(9), t(12)), [rec("available", t(9), t(10))]).status).toBe("unknown");
  });
  it("unavailable wins over available; tentative is tentative", () => {
    expect(availabilityFor("Ana", W(t(9), t(12)), [rec("available", t(8), t(17)), rec("unavailable", t(11), t(13))]).status).toBe("unavailable");
    expect(availabilityFor("Ana", W(t(9), t(12)), [rec("tentative", t(8), t(17))]).status).toBe("tentative");
  });
  it("ignores other people and malformed windows", () => {
    expect(availabilityFor("Bo", W(t(9), t(12)), [rec("available", t(8), t(17))]).status).toBe("unknown");
    expect(win("2026-11-01T10:00:00Z", "2026-11-01T09:00:00Z")).toBeNull();
  });
});

describe("offers (KF-179, 181, 182)", () => {
  const off = (o: Partial<Offer> = {}): Offer => ({ id: "o1", person: "Ana", role: "Audio", requirementId: "r1", state: "offered", deadline: iso(t(12)), ...o });
  it("expires when read after the deadline, without changing other states", () => {
    expect(effectiveOfferState("offered", iso(t(12)), t(13))).toBe("expired");
    expect(effectiveOfferState("offered", iso(t(12)), t(11))).toBe("offered");
    expect(effectiveOfferState("accepted", iso(t(12)), t(13))).toBe("accepted");
  });
  it("only accepted and confirmed offers hold a seat", () => {
    const all = [off({ id: "a", state: "accepted" }), off({ id: "b", state: "offered" }), off({ id: "c", state: "declined" }), off({ id: "d", state: "confirmed" })];
    expect(seatsLeft(3, "r1", all)).toBe(1);
    expect(seatsLeft(1, "r1", all)).toBe(0);
  });
  it("the second of two quick acceptances for the last seat is refused", () => {
    const first = off({ id: "a" }), second = off({ id: "b", person: "Bo" });
    expect(acceptCheck(first, 1, [first, second], t(10)).ok).toBe(true);
    const afterFirst = [{ ...first, state: "accepted" as const }, second];
    expect(acceptCheck(second, 1, afterFirst, t(10))).toEqual({ ok: false, reason: "The seats for this requirement are already taken." });
  });
  it("refuses an expired or non-open offer with the reason", () => {
    expect(acceptCheck(off(), 1, [], t(13))).toMatchObject({ ok: false, reason: expect.stringContaining("reply-by") });
    expect(acceptCheck(off({ state: "declined" }), 1, [], t(10))).toMatchObject({ ok: false, reason: expect.stringContaining("declined") });
  });
});

describe("conflicts and buffers (KF-183)", () => {
  const o = (id: string, from: number, to: number, person = "Ana", state: Offer["state"] = "accepted"): Offer => ({ id, person, role: "x", startsAt: iso(from), endsAt: iso(to), state });
  it("finds an overlap and a too-short gap, ignores other people and dead offers", () => {
    expect(findConflicts([o("a", t(9), t(12)), o("b", t(11), t(14))], 30)).toEqual([{ person: "Ana", a: "a", b: "b", kind: "overlap", gapMinutes: 0 }]);
    expect(findConflicts([o("a", t(9), t(12)), o("b", t(12, 10), t(14))], 30)[0]).toMatchObject({ kind: "buffer", gapMinutes: 10 });
    expect(findConflicts([o("a", t(9), t(12)), o("b", t(11), t(14), "Bo")], 30)).toEqual([]);
    expect(findConflicts([o("a", t(9), t(12)), o("b", t(11), t(14), "Ana", "declined")], 30)).toEqual([]);
    expect(findConflicts([o("a", t(9), t(12)), o("b", t(13), t(14))], 30)).toEqual([]);
  });
});

describe("credentials (KF-184)", () => {
  const c = (expiresOn?: string) => [{ person: "Ana", name: "Rigging", expiresOn }];
  it("missing, expired, expiring, valid, and no end date", () => {
    expect(credentialCheck([], "Ana", "Rigging", t(9)).status).toBe("missing");
    expect(credentialCheck(c("2026-10-01"), "Ana", "Rigging", t(9)).status).toBe("expired");
    expect(credentialCheck(c("2026-11-20"), "Ana", "Rigging", t(9)).status).toBe("expiring");
    expect(credentialCheck(c("2027-06-01"), "Ana", "Rigging", t(9)).status).toBe("valid");
    expect(credentialCheck(c(undefined), "Ana", "rigging", t(9))).toMatchObject({ status: "valid", detail: expect.stringContaining("no end date") });
  });
});

describe("fatigue signals (KF-185)", () => {
  const s = (a: number, b: number) => ({ person: "Ana", start: a, end: b });
  it("flags a long stretch and clears it with a real break", () => {
    expect(fatigueSignals([s(t(8), t(16))], [])[0]).toMatchObject({ kind: "long-stretch" });
    expect(fatigueSignals([s(t(8), t(16))], [s(t(12), t(12, 45))])).toEqual([]);
    expect(fatigueSignals([s(t(8), t(16))], [s(t(12), t(12, 10))])[0]).toMatchObject({ kind: "long-stretch" });
  });
  it("flags short rest between shifts", () => {
    expect(fatigueSignals([s(t(8), t(16)), s(t(0, 0, 2), t(5, 0, 2))], []).find((x) => x.kind === "short-rest")).toMatchObject({ kind: "short-rest", detail: expect.stringContaining("8 h") });
  });
});

describe("recovery options (KF-186)", () => {
  it("leaves out unavailable and conflicting people and ranks known availability first", () => {
    const slot = W(t(9), t(12));
    const avail = [{ person: "Bo", from: iso(t(8)), to: iso(t(17)), status: "available" as const }, { person: "Cy", from: iso(t(8)), to: iso(t(17)), status: "unavailable" as const }];
    const offers: Offer[] = [{ id: "x", person: "Di", role: "r", startsAt: iso(t(10)), endsAt: iso(t(11)), state: "confirmed" }];
    const out = recoveryOptions(slot, [{ person: "Ed" }, { person: "Bo" }, { person: "Cy" }, { person: "Di" }], avail, offers, 30);
    expect(out.map((x) => x.person)).toEqual(["Bo", "Ed"]);
    expect(out[1].availability.status).toBe("unknown");
  });
});
