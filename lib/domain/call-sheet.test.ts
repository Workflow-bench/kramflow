import { describe, expect, it } from "vitest";
import { buildCallSheet } from "./call-sheet";
import type { Assignment, Requirement } from "@/lib/domain/requirements";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, order: number, partitionId: string | null = null): Program => ({ id, order, type: "item", title: id, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
const sessions: Session[] = [
  { id: "sA", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [{ id: "sec1", sessionId: "sA", label: "Opening", sortOrder: 1, startTime: null }], items: [cue("c1", 1, "sec1")] },
  { id: "sB", sheetName: "b", eventName: "E", dayLabel: "Day 1", sessionLabel: "Evening", partitions: [], items: [cue("c2", 1)] },
];
const req = (id: string, o: Partial<Requirement> = {}): Requirement => ({ id, eventId: "e", kind: "role", scope: { level: "event", id: null }, title: id, quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: "Audio", ownerName: null, ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", removedAt: null, ...o });
const asg = (id: string, requirementId: string, o: Partial<Assignment> = {}): Assignment => ({ id, eventId: "e", requirementId, label: id, personId: null, mode: "manual", source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, callTime: null, callLocation: null, releaseTime: null, callVersion: 1, invitedAt: null, response: null, respondedAt: null, issuedVersion: null, issuedAt: null, acknowledgedVersion: null, acknowledgedAt: null, version: 1, createdAt: "2026-11-01T00:00:00Z", removedAt: null, ...o });
const base = { sessions, tz: "Asia/Kolkata", generatedAt: "2026-11-01T06:00:00Z", people: [{ id: "p1", name: "Ana Crew" }] };

describe("call sheet (KF-176)", () => {
  it("shows the event time zone's date and time, the latest issued call version and each call's own version", () => {
    const s = buildCallSheet({ ...base, requirements: [req("r1", { scope: { level: "show", id: "sA" } })], assignments: [asg("a1", "r1", { personId: "p1", callTime: "2026-11-01T03:30:00Z", callLocation: "Stage door", releaseTime: "2026-11-01T11:00:00Z", callVersion: 3, issuedVersion: 3, acknowledgedVersion: 3 })] });
    const r = s.groups[0].rows[0];
    expect([r.callDate, r.callTime, r.releaseTime, r.location, r.person, r.callVersion, r.issuedVersion]).toEqual(["Sun, 1 Nov 2026", "09:00", "16:30", "Stage door", "Ana Crew", 3, 3]);
    expect(s.latestIssuedCall).toBe(3);
    expect(r.flag).toBe("issued");
    expect(r.state).toBe("acknowledged");
  });
  it("keeps unissued, changed-since-issue, declined and awaiting-response distinct, with the response still owed", () => {
    const s = buildCallSheet({ ...base, requirements: [req("r1", { scope: { level: "show", id: "sA" }, quantity: 5 })], assignments: [
      asg("draft", "r1"), asg("invited", "r1", { invitedAt: "2026-11-01T00:00:00Z" }), asg("declined", "r1", { response: "declined" }),
      asg("changed", "r1", { callVersion: 4, issuedVersion: 3, acknowledgedVersion: 3 }), asg("issued", "r1", { callVersion: 2, issuedVersion: 2 }),
    ] });
    const by = Object.fromEntries(s.groups[0].rows.map((r) => [r.person, r]));
    expect(by.draft.flag).toBe("unissued");
    expect(by.invited.flag).toBe("unissued");
    expect(by.invited.outstanding).toMatch(/accept or decline/);
    expect(by.declined.flag).toBe("declined");
    expect(by.changed.flag).toBe("changed");
    expect(by.changed.outstanding).toMatch(/issue|Issue/);
    expect(by.issued.outstanding).toMatch(/acknowledge/);
    expect(s.totals).toEqual({ calls: 5, notIssued: 2, changedSinceIssue: 1, awaitingResponse: 2, declined: 1 });
  });
  it("contacts are on the sheet only when passed in; otherwise there is no contact value anywhere in the result", () => {
    const common = { ...base, requirements: [req("r1")], assignments: [asg("a1", "r1", { personId: "p1" })] };
    const without = buildCallSheet(common);
    expect(without.contactsIncluded).toBe(false);
    expect(JSON.stringify(without)).not.toContain("555");
    const withC = buildCallSheet({ ...common, contacts: { p1: { phone: "+1 555 0100", email: null } } });
    expect(withC.contactsIncluded).toBe(true);
    expect(withC.groups[0].rows[0].contact).toBe("+1 555 0100");
    expect(buildCallSheet({ ...common, contacts: {} }).groups[0].rows[0].contact).toBeNull();
  });
  it("groups by the real show: event-wide, show, section and cue scope; something no longer in the plan is its own labelled group; shows in plan order", () => {
    const reqs = [req("rEvent"), req("rShowB", { scope: { level: "show", id: "sB" } }), req("rSec", { scope: { level: "section", id: "sec1" } }), req("rCue", { scope: { level: "cue", id: "c2" } }), req("rGone", { scope: { level: "cue", id: "ghost" } })];
    const s = buildCallSheet({ ...base, requirements: reqs, assignments: reqs.map((r) => asg(`a-${r.id}`, r.id)) });
    expect(s.groups.map((g) => g.label)).toEqual(["Whole event", "Day 1 Morning", "Day 1 Evening", "Attached to something no longer in the plan"]);
    expect(s.groups[1].rows.map((r) => r.role)).toEqual(["rSec"]);
    expect(s.groups[2].rows.map((r) => r.role).sort()).toEqual(["rCue", "rShowB"]);
  });
  it("an unfilled role slot is listed as missing, never padded; removed requirements and assignments are not listed; empty is empty", () => {
    const s = buildCallSheet({ ...base, requirements: [req("r1", { quantity: 3 }), req("gone", { removedAt: "2026-11-01T00:00:00Z" })], assignments: [asg("a1", "r1"), asg("a2", "r1", { removedAt: "2026-11-01T00:00:00Z" }), asg("a3", "gone")] });
    expect(s.groups[0].unfilled).toEqual([{ role: "r1", missing: 2 }]);
    expect(s.groups[0].rows).toHaveLength(1);
    expect(buildCallSheet({ ...base, requirements: [], assignments: [] }).groups).toEqual([]);
  });
  it("orders by call instant, with calls that have no time last; an invalid time is 'not set', not a wrong time", () => {
    const s = buildCallSheet({ ...base, requirements: [req("r1", { quantity: 3 })], assignments: [asg("late", "r1", { callTime: "2026-11-01T10:00:00Z" }), asg("none", "r1"), asg("bad", "r1", { callTime: "not a time" }), asg("early", "r1", { callTime: "2026-10-31T23:00:00Z" })] });
    expect(s.groups[0].rows.map((r) => r.person)).toEqual(["early", "late", "bad", "none"]);
    expect(s.groups[0].rows.find((r) => r.person === "bad")!.callTime).toBeNull();
  });
  it("a long name is kept whole (the page wraps it); nothing is truncated here", () => {
    const long = "A".repeat(200);
    expect(buildCallSheet({ ...base, requirements: [req("r1")], assignments: [asg(long, "r1")] }).groups[0].rows[0].person).toBe(long);
  });
});
