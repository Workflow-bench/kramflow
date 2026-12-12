import { describe, expect, it } from "vitest";
import { personalView } from "./personal";
import type { Assignment, Requirement } from "./requirements";
import type { CueMeta } from "./cue-fingerprint";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const cue = (id: string): CueMeta => ({ id, showId: "s1", showLabel: "Day 1 AM", title: `Cue ${id}`, order: 1, start: "2026-11-01T14:00:00Z", presenter: null, mic: true, inactive: false, sectionId: null });
const req = (id: string, cueId: string, details: Record<string, string> = {}): Requirement => ({ id, eventId: "e", kind: "person", scope: { level: "cue", id: cueId }, title: `Talk ${cueId}`, quantity: 1, windowStart: null, windowEnd: null, location: "Main stage", criticality: "critical", department: null, ownerName: null, ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", removedAt: null });
const asg = (id: string, requirementId: string, personId: string): Assignment => ({ id, eventId: "e", requirementId, label: personId, personId, mode: "internal", source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, callTime: "2026-11-01T13:00:00Z", callLocation: "Stage door", releaseTime: null, callVersion: 1, invitedAt: null, response: null, respondedAt: null, issuedVersion: null, issuedAt: null, acknowledgedVersion: null, acknowledgedAt: null, version: 1, createdAt: "2026-11-01T00:00:00Z", removedAt: null });

describe("presenter-facing personal view (KF-198, 199)", () => {
  const input = {
    myPersonIds: ["me"],
    requirements: [req("r1", "c1", { stage: "Stage left", escort: "Priya", holding: "Green room 2", transition: "Walk on after the video", directions: "Stand at the lectern", scriptVersion: "v3" }), req("r2", "c2", { stage: "Secret", directions: "Someone else's" })],
    assignments: [asg("a1", "r1", "me"), asg("a2", "r2", "other")],
    assertions: [], media: [], cues: { c1: cue("c1"), c2: cue("c2") }, nowMs: NOW,
  };
  it("returns only my appearances, with entrance, holding area, escort, transition and directions", () => {
    const v = personalView(input);
    expect(v.appearances).toHaveLength(1);
    expect(v.appearances[0]).toMatchObject({ cueId: "c1", stage: "Stage left", escort: "Priya", holding: "Green room 2", transition: "Walk on after the video", directions: "Stand at the lectern", scriptVersion: "v3" });
  });
  it("nothing about another person's cue, and no field outside the allow-list (no notes, no contacts)", () => {
    const v = personalView(input);
    const json = JSON.stringify(v);
    expect(json).not.toContain("Secret");
    expect(json).not.toContain("Someone else");
    const allowed = new Set(["requirementId", "assignmentId", "cueId", "cueTitle", "sectionLabel", "showLabel", "start", "stage", "mic", "escort", "holding", "transition", "directions", "scriptVersion", "media", "stepsDone", "stepsNotCurrent"]);
    expect(Object.keys(v.appearances[0]).filter((k) => !allowed.has(k))).toEqual([]);
  });
  it("an unlinked account sees nothing", () => {
    expect(personalView({ ...input, myPersonIds: [] })).toEqual({ linked: false, next: null, calls: [], appearances: [] });
  });
});
