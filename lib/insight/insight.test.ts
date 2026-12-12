import { describe, expect, it } from "vitest";
import type { PlanDiff } from "@/lib/plan/diff";
import { briefingDelta } from "./briefing-delta";
import { blockerChain } from "./blocker-chain";
import { horizonFor } from "./horizon";
import { discrepancies } from "./discrepancy";
import { changeReceipts } from "./receipts";
import { quiet, type Alert } from "./alerts";
import type { Assertion, Blocker, Evaluation, Requirement } from "@/lib/domain/requirements";

const diff = { identical: false, schema: null, sessions: [], sections: [], summary: { added: 0, removed: 0, moved: 0, changed: 2, consequential: 2, minor: 1 }, cues: [
  { kind: "changed", cueId: "c1", name: "Opening", sessionId: "s", consequential: true, fields: [{ field: "start", label: "Start", before: "9:00", after: "9:15", consequential: true }, { field: "notes", label: "Notes", before: null, after: "x", consequential: false }, { field: "mic", label: "Mics", before: false, after: true, consequential: true }] },
  { kind: "changed", cueId: "c2", name: "Panel", sessionId: "s", consequential: true, fields: [{ field: "stageLights", label: "Stage lights", before: "a", after: "b", consequential: true }] },
  { kind: "removed", cueId: "c3", name: "Cut thing", sessionId: "s", consequential: true },
] } as unknown as PlanDiff;
describe("briefing delta (KF-359)", () => {
  it("a person sees changes to their own cues, and their department's fields elsewhere; small edits are counted, not shown", () => {
    const d = briefingDelta(diff, { cueIds: new Set(["c1"]), department: "lighting" });
    expect(d.items.map((i) => `${i.cueId}:${i.text}`)).toEqual(["c1:Start: 9:00 → 9:15", "c1:Mics: false → true", "c2:Stage lights: a → b"]);
    expect(d.hiddenMinor).toBe(1);
    expect(d.reackRequired).toBe(true);
    expect(d.items[2].action).toBeNull();
  });
  it("the caller or editor sees every consequential change; nothing for someone untouched says so", () => {
    expect(briefingDelta(diff, { cueIds: new Set(), everything: true }).items).toHaveLength(5);
    expect(briefingDelta(diff, { cueIds: new Set(["zz"]) }).summary).toBe("Nothing that affects you changed.");
    expect(briefingDelta(null, { cueIds: new Set() }).summary).toBe("Nothing to compare with.");
    expect(briefingDelta(diff, { cueIds: new Set(["c3"]) }).items[0]).toMatchObject({ text: "Removed from the plan.", action: expect.stringContaining("acknowledge") });
  });
});

const req = (o: Partial<Requirement> = {}): Requirement => ({ id: "r1", eventId: "e", kind: "resource", scope: { level: "cue", id: "c1" }, title: "Wireless mic", quantity: 2, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: "Audio", ownerName: "Lee", ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "", updatedAt: "", removedAt: null, ...o });
const blocker = (o: Partial<Blocker> = {}): Blocker => ({ requirementId: "r1", title: "Wireless mic", kind: "resource", criticality: "critical", state: "short", cause: "1 of 2 places still empty", cueIds: ["c1"], scope: { level: "cue", id: "c1" }, owner: "Lee", ageMinutes: 90, evidence: null, nextAction: "Fill the remaining places (Lee)", ...o });
const ev = (o: Partial<Evaluation> = {}): Evaluation => ({ requirementId: "r1", state: "short", underlying: "short", reasons: ["1 of 2 places still empty"], assignedCount: 1, shortBy: 1, stageReached: null, lastConfirmed: null, flag: null, override: null, provenance: { kind: "manual", label: "", ageMinutes: null, url: null }, sinceMs: 0, ...o });
describe("blocker chain (KF-360)", () => {
  it("ends in a named owner and a concrete next action, without claiming safety", () => {
    const c = blockerChain({ id: "c1", title: "Opening", order: 1 }, [blocker()], new Map([["r1", req()]]), new Map([["r1", ev()]]));
    expect(c.blocked).toBe(true);
    expect(c.steps.map((s) => s.label)).toEqual(["Cue 1: Opening", "Wireless mic (short)", "Places", "Evidence", "Owner"]);
    expect(c.sentence).toContain("Lee owns it");
    expect(c.sentence).toContain("Next: Fill the remaining places");
    expect(c.sentence).not.toMatch(/\bsafe\b|certif/i);
  });
  it("an unblocked cue says only that nothing recorded blocks it, and that this is not a safety check; an owner-less blocker says nobody is named", () => {
    const ok = blockerChain({ id: "c9", title: "Closing", order: 9 }, [blocker()], new Map(), new Map());
    expect(ok.blocked).toBe(false);
    expect(ok.sentence).toContain("not a safety check");
    expect(blockerChain({ id: "c1", title: "Opening", order: 1 }, [blocker({ owner: null })], new Map([["r1", req({ ownerName: null })]]), new Map([["r1", ev()]])).sentence).toContain("Nobody is named as owner");
  });
});
describe("horizon (KF-361)", () => {
  const NOW = 1_800_000_000_000;
  const m = (min: number) => NOW + min * 60_000;
  const items = [{ kind: "call" as const, at: m(4), title: "Your call" }, { kind: "cue" as const, at: m(25), title: "Your cue" }, { kind: "prep" as const, at: m(-5), title: "Mic check not done", unresolved: true }, { kind: "change" as const, at: null, title: "Open change to acknowledge", unresolved: true }];
  it("shows the window, keeps overdue unresolved items on top and counts what is later; the span is adjustable", () => {
    const h = horizonFor(items, NOW, 10);
    expect(h.overdue.map((i) => i.title)).toEqual(["Mic check not done"]);
    expect(h.upcoming.map((i) => i.title)).toEqual(["Open change to acknowledge", "Your call"]);
    expect(h.later).toBe(1);
    expect(horizonFor(items, NOW, 30).upcoming.map((i) => i.title)).toContain("Your cue");
    expect(horizonFor(items, NOW, 999).windowMinutes).toBe(10);
  });
  it("an empty window says so and mentions what follows", () => {
    expect(horizonFor([{ kind: "cue", at: m(40), title: "x" }], NOW, 10).empty).toBe("Nothing for you in the next 10 minutes; 1 later item follows.");
  });
});
const ast = (o: Partial<Assertion>): Assertion => ({ id: "a", eventId: "e", requirementId: "r1", assignmentId: null, stage: "ready", outcome: "confirmed", actorUserId: "u", actorName: "Sam", at: "2026-11-01T11:00:00Z", planVersion: 1, cueFingerprint: null, assetVersion: null, note: null, expiresAt: null, assignmentIdentity: null, covers: null, ...o });
describe("plan versus room (KF-362)", () => {
  const NOW = Date.parse("2026-11-01T12:00:00Z");
  const src = (syncedAt: string | null, unknown = false) => ({ system: "Rental system", ref: null, url: null, syncedAt, updatedAt: null, unknown });
  it("shows the commitment and the observation side by side with who said each; never merges them", () => {
    const d = discrepancies([req({ source: src("2026-11-01T11:30:00Z") })], [ast({ outcome: "flagged", note: "Case is empty" })], NOW);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: "source-vs-flag", commitment: { who: "Rental system" }, observation: { who: "Sam", says: "flagged a problem: Case is empty" }, resolveWith: "Lee" });
  });
  it("a confirmation against an unknown or stale source is a discrepancy; agreement and hand-entered requirements are not", () => {
    expect(discrepancies([req({ source: src(null) })], [ast({})], NOW)[0].kind).toBe("source-unknown-vs-confirmed");
    expect(discrepancies([req({ source: src("2026-10-20T00:00:00Z") })], [ast({})], NOW)[0].kind).toBe("source-stale-vs-confirmed");
    expect(discrepancies([req({ source: src("2026-11-01T11:30:00Z") })], [ast({})], NOW)).toEqual([]);
    expect(discrepancies([req()], [ast({ outcome: "flagged" })], NOW)).toEqual([]);
    expect(discrepancies([req({ source: src("2026-11-01T11:30:00Z") })], [ast({ outcome: "flagged" }), ast({ outcome: "withdrawn", at: "2026-11-01T11:45:00Z" })], NOW)).toHaveLength(1);
  });
});
describe("change receipts (KF-363)", () => {
  it("names which earlier confirmation is now out of date and why, grouped by owner; unconfirmed or ready requirements get none", () => {
    const stale = ev({ state: "stale", reasons: ["The cue changed after it was confirmed."], lastConfirmed: { at: "2026-11-01T11:00:00Z", actorName: "Sam", stage: "mic_ready", planVersion: 1 }, sinceMs: 5 });
    const r = changeReceipts([req(), req({ id: "r2", ownerName: "Bo" }), req({ id: "r3" })], new Map([["r1", stale], ["r2", ev({ state: "ready" })], ["r3", ev({ state: "stale", lastConfirmed: null })]]), []);
    expect(r.total).toBe(1);
    expect(r.byOwner.Lee[0]).toMatchObject({ statement: "Sam confirmed “Wireless mic” (mic ready)", why: ["The cue changed after it was confirmed."] });
  });
});
describe("alert quieting (KF-366)", () => {
  const a = (id: string, o: Partial<Alert>): Alert => ({ id, key: id, priority: "normal", title: `T${id}`, owner: null, at: Number(id), ...o });
  it("a repeated notice is one; low urgency is grouped by title; urgent is never merged away and stays in its own queue", () => {
    const q = quiet([a("1", { key: "k", title: "Cue 3 moved" }), a("2", { key: "k", title: "Cue 3 moved" }), a("3", { priority: "low", title: "Typo fixed" }), a("4", { priority: "low", title: "Typo fixed", key: "x4" }), a("5", { priority: "urgent", key: "u" }), a("6", { priority: "urgent", key: "u" })]);
    expect(q.collapsedDuplicates).toBe(1);
    expect(q.normal).toHaveLength(1);
    expect(q.grouped).toEqual([{ title: "Typo fixed", count: 2, latestAt: 4, ids: ["3", "4"] }]);
    expect(q.criticalCount).toBe(2);
    expect(q.critical.map((x) => x.id)).toEqual(["6", "5"]);
  });
  it("nothing critical is lost however many other notices there are", () => {
    const many = Array.from({ length: 50 }, (_, i) => a(String(i + 10), { priority: "low", title: "Edit" }));
    expect(quiet([...many, a("1", { priority: "urgent" })]).criticalCount).toBe(1);
  });
});

import { blastRadius } from "./blast-radius";
import type { Session } from "@/lib/types";
describe("blast radius (KF-364)", () => {
  const mk = (id: string, order: number, computed: boolean) => ({ id, order, status: "confirmed", timeIsComputed: computed }) as never;
  const sessions = [{ id: "s", items: [mk("a", 1, false), mk("b", 2, true), mk("c", 3, true), mk("d", 4, false)] }] as unknown as Session[];
  const impact = { departments: [{ department: "Audio", requirements: [{ id: "r1", title: "Wireless mic", owner: null, criticality: "critical" }, { id: "r2", title: "Opening video", owner: null, criticality: "critical" }] }], people: [{ userId: "u", label: "Ana", via: "Wireless mic" }, { userId: null, label: "Bo", via: "Wireless mic" }] };
  const reqs = [mkReq({ id: "r1", kind: "resource", title: "Wireless mic" }), mkReq({ id: "r2", kind: "media", title: "Opening video" })];
  it("counts later cues that recalculate and ones with fixed starts, and lists people, equipment, media, screens and acknowledgements", () => {
    const b = blastRadius({ cueIds: ["a"], sessions, impact, requirements: reqs, acknowledgedNow: 3, readinessKnown: true });
    expect(b.timing).toMatchObject({ recalculated: 2, fixed: 1 });
    expect(b.timing.sentence).toContain("fixed start time that will not move");
    expect(b.people).toEqual([{ label: "Ana", via: "Wireless mic", hasAccount: true }, { label: "Bo", via: "Wireless mic", hasAccount: false }]);
    expect(b.equipment).toEqual(["Wireless mic"]);
    expect(b.media).toEqual(["Opening video"]);
    expect(b.acknowledgements.sentence).toContain("3 people have acknowledged");
    expect(b.unknown.join(" ")).toContain("Only requirements that were recorded");
  });
  it("marks unknown coverage explicitly: no readiness, unknown acknowledgements; changing the last cue shifts nothing", () => {
    const b = blastRadius({ cueIds: ["d"], sessions, impact: { departments: [], people: [] }, requirements: [], acknowledgedNow: null, readinessKnown: false });
    expect(b.timing.sentence).toBe("No later cue in these shows follows the changed ones.");
    expect(b.acknowledgements.needAgain).toBeNull();
    expect(b.unknown[0]).toContain("readiness isn't available");
  });
});
function mkReq(o: Partial<Requirement>): Requirement { return { id: "r", eventId: "e", kind: "resource", scope: { level: "cue", id: "a" }, title: "x", quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: null, ownerName: null, ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "", updatedAt: "", removedAt: null, ...o } as Requirement; }

import { handoverBrief } from "./handover";
describe("caller handover brief (KF-365)", () => {
  it("summarises now/next/blockers/issues and never takes control", () => {
    const b = handoverBrief({ current: { id: "c1", name: "Keynote" }, next: [{ id: "c2", name: "Panel", startsAt: "10:30" }], blockers: [{ title: "Mic", cause: "Not confirmed", criticality: "critical", state: "assigned" } as never, { title: "Slide", cause: "ok", criticality: "critical", state: "ready" } as never], openIssues: [{ id: "i", text: "Stage left light out" }], pendingChanges: [], heldCues: [{ id: "h", name: "Awards" }], controlHolder: null, generatedBy: "Ana" });
    expect(b.takesControl).toBe(false);
    expect(b.headline).toBe("On air: Keynote. 1 critical need not ready. 1 open issue.");
    expect(b.sections.find((s) => s.title === "Next")!.lines).toEqual(["Panel (planned 10:30)"]);
    expect(b.sections.find((s) => s.title === "Critical needs not ready")!.lines).toEqual(["Mic: Not confirmed"]);
    expect(b.unknown[0]).toContain("not known");
  });
  it("says so when nothing is running or recorded", () => {
    const b = handoverBrief({ current: null, next: [], blockers: [], openIssues: [], pendingChanges: [], heldCues: [], controlHolder: "Bo", generatedBy: "Ana" });
    expect(b.headline).toContain("Nothing is running.");
    expect(b.unknown[0]).toContain("held by Bo");
  });
});
