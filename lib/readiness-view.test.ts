import { describe, expect, it } from "vitest";
import { buildReadinessView, type SnapshotData } from "./readiness-view";
import type { Assertion, Requirement } from "@/lib/domain/requirements";
import { cueFingerprintOf, cueIndex } from "@/lib/domain/cue-fingerprint";
import type { Program, Session } from "@/lib/types";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items: [cue("c1", 1), cue("c2", 2), cue("c3", 3), cue("c9", 9), cue("cut", 4, { status: "cut" })] }];
const req = (id: string, cueId: string, o: Partial<Requirement> = {}): Requirement => ({ id, eventId: "e", kind: "space", scope: { level: "cue", id: cueId }, title: id, quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: null, ownerName: null, ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", removedAt: null, ...o });
const snap = (requirements: Requirement[], assertions: Assertion[] = []): SnapshotData => ({ serverNow: "2026-11-01T12:00:00Z", planVersion: 2, requirements, assignments: [], assertions, media: [] });

describe("buildReadinessView", () => {
  it("one derivation: blockers, focus and summary come from the same evaluation", () => {
    const v = buildReadinessView(snap([req("r1", "c1"), req("r2", "c9"), req("r3", "ghost"), req("r4", "cut")]), sessions, { showId: "s1", currentOrder: 1 }, NOW);
    expect(v.blockers.map((b) => b.requirementId).sort()).toEqual(["r1", "r2"]);
    expect(v.focus.imminent.map((b) => b.requirementId)).toEqual(["r1"]);
    expect(v.focus.later.map((b) => b.requirementId)).toEqual(["r2"]);
    expect(v.summary.critical).toMatchObject({ total: 2, blocking: 2, ready: 0 });
    expect(v.summary.allCriticalCovered).toBe(false);
  });
  it("a requirement on a removed cue is reported as orphaned, and on a cut cue as inactive: neither blocks nor disappears", () => {
    const v = buildReadinessView(snap([req("r3", "ghost"), req("r4", "cut")]), sessions, { showId: "s1", currentOrder: 1 }, NOW);
    expect(v.orphaned.map((r) => r.id)).toEqual(["r3"]);
    expect(v.inactive.map((r) => r.id)).toEqual(["r4"]);
    expect(v.blockers).toHaveLength(0);
    expect(v.summary.allCriticalCovered).toBe(false); // nothing active and critical is recorded: never "all covered"
  });
  it("a cue edited after confirmation turns the confirmation stale in the derived view", () => {
    const original = sessions[0].items[0];
    const ok: Assertion = { id: "a", eventId: "e", requirementId: "r1", assignmentId: null, stage: "ready", outcome: "confirmed", actorUserId: "u", actorName: "Sam", at: "2026-11-01T11:00:00Z", planVersion: 2, cueFingerprint: cueFingerprintOf(original), assetVersion: null, note: null, expiresAt: null, assignmentIdentity: null, covers: null };
    const live = { showId: "s1", currentOrder: null };
    expect(buildReadinessView(snap([req("r1", "c1")], [ok]), sessions, live, NOW).evals.get("r1")!.state).toBe("ready");
    const edited: Session[] = [{ ...sessions[0], items: sessions[0].items.map((p) => (p.id === "c1" ? { ...p, notes: "moved to stage left" } : p)) }];
    const v = buildReadinessView(snap([req("r1", "c1")], [ok]), edited, live, NOW);
    expect(v.evals.get("r1")!.state).toBe("stale");
    expect(v.blockers[0].cause).toMatch(/cue changed/);
  });
});

describe("section requirements (KF-160)", () => {
  const part = (id: string) => ({ id, sessionId: "s1", label: id.toUpperCase(), sortOrder: 1, startTime: null });
  const sec = (over: Partial<Session> = {}, members: Record<string, string[]> = { "sec-a": ["c1", "c2"], "sec-empty": [], "sec-cut": ["cut"] }): Session[] => [{
    ...sessions[0], partitions: Object.keys(members).map(part), ...over,
    items: sessions[0].items.map((p) => ({ ...p, partitionId: Object.entries(members).find(([, ids]) => ids.includes(p.id))?.[0] ?? null })),
  }];
  const sreq = (id: string, sectionId: string, o: Partial<Requirement> = {}) => req(id, sectionId, { scope: { level: "section", id: sectionId }, ...o });
  const live = { showId: "s1", currentOrder: 1 };
  it("affects exactly the member cues: it blocks, is listed as imminent when a member is near, and names no non-members", () => {
    const v = buildReadinessView(snap([sreq("rs", "sec-a")]), sec(), live, NOW);
    expect(v.blockers).toHaveLength(1);
    expect(v.blockers[0].cueIds).toEqual(["c1", "c2"]);
    expect(v.focus.imminent.map((b) => b.requirementId)).toEqual(["rs"]);
    expect(v.active.map((r) => r.id)).toEqual(["rs"]);
  });
  it("a section far from the current cue is 'later'", () => {
    const far = sec({}, { "sec-a": ["c9"] });
    expect(buildReadinessView(snap([sreq("rs", "sec-a")]), far, live, NOW).focus.later.map((b) => b.requirementId)).toEqual(["rs"]);
  });
  it("an empty section, a section whose cues are all cut, and one on a cancelled show do not block and say why; a missing section is orphaned", () => {
    const v = buildReadinessView(snap([sreq("e", "sec-empty"), sreq("c", "sec-cut"), sreq("ghost", "sec-gone")]), sec(), live, NOW);
    expect(v.blockers).toHaveLength(0);
    expect(v.inactive.map((r) => r.id).sort()).toEqual(["c", "e"]);
    expect(v.notCountingWhy.e).toMatch(/no cues/);
    expect(v.notCountingWhy.c).toMatch(/cut/);
    expect(v.orphaned.map((r) => r.id)).toEqual(["ghost"]);
    const cancelled = buildReadinessView(snap([sreq("x", "sec-a")]), sec({ cancelledAt: "2026-11-01T00:00:00Z" }), live, NOW);
    expect(cancelled.inactive.map((r) => r.id)).toEqual(["x"]);
    expect(cancelled.notCountingWhy.x).toMatch(/archived or cancelled/);
  });
  it("a cue id or show id is never taken as a section", () => {
    const v = buildReadinessView(snap([sreq("bad1", "c1"), sreq("bad2", "s1")]), sec(), live, NOW);
    expect(v.orphaned.map((r) => r.id).sort()).toEqual(["bad1", "bad2"]);
  });
  it("a cue added to, removed from or edited within the section makes an earlier confirmation out of date", () => {
    const base = sec();
    
    const fp = cueIndex(base).fingerprints["sec-a"];
    const ok: Assertion = { id: "a", eventId: "e", requirementId: "rs", assignmentId: null, stage: "ready", outcome: "confirmed", actorUserId: "u", actorName: "Sam", at: "2026-11-01T11:00:00Z", planVersion: 2, cueFingerprint: fp, assetVersion: null, note: null, expiresAt: null, assignmentIdentity: null, covers: null };
    expect(buildReadinessView(snap([sreq("rs", "sec-a")], [ok]), base, live, NOW).evals.get("rs")!.state).toBe("ready");
    const moved = sec({}, { "sec-a": ["c1", "c2", "c3"], "sec-empty": [], "sec-cut": ["cut"] });
    expect(buildReadinessView(snap([sreq("rs", "sec-a")], [ok]), moved, live, NOW).evals.get("rs")!.reasons[0]).toBe("The section changed after this was confirmed");
    const edited = sec();
    edited[0].items = edited[0].items.map((p) => (p.id === "c2" ? { ...p, notes: "changed" } : p));
    expect(buildReadinessView(snap([sreq("rs", "sec-a")], [ok]), edited, live, NOW).evals.get("rs")!.state).toBe("stale");
  });
});

describe("shortage explanation in the derived view (KF-210, 211)", () => {
  const live = { showId: "s1", currentOrder: 1 };
  it("a requirement that needs more than is assigned names the shortfall and the cues it reaches; a met one has none", () => {
    const v = buildReadinessView(snap([req("rq", "s1", { kind: "resource", scope: { level: "show", id: "s1" }, quantity: 3, title: "Wireless mics" }), req("met", "c2", { quantity: 1, kind: "role" })]), sessions, live, NOW);
    expect(v.shortages.rq?.short).toBe(3);
    expect(v.shortages.rq?.headline).toContain("Wireless mics: needs 3, none assigned, 3 short");
    expect(v.shortages.rq?.affected.map((a) => a.id)).toEqual(["c1", "c2", "c3", "c9"]);
  });
  it("inactive and orphaned requirements are not listed as shortages", () => {
    const v = buildReadinessView(snap([req("gone", "ghost", { kind: "resource", quantity: 2 }), req("cutreq", "cut", { kind: "resource", quantity: 2 })]), sessions, live, NOW);
    expect(Object.keys(v.shortages)).toEqual([]);
  });
});
