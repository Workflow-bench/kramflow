import { describe, expect, it } from "vitest";
import {
  assignmentIdentity, stepStatus, callState, crewSlots, evaluateRequirement, explainBlocker, fallbackPacket, focusBlockers, isBlocking, mayAssert, mediaStatus, nextCallFor, provenanceOf, responseNeeded, summarize,
  type Assertion, type Assignment, type EvalContext, type MediaAsset, type Requirement, type SourceInfo,
} from "./requirements";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const noSource: SourceInfo = { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false };
const req = (o: Partial<Requirement> = {}): Requirement => ({
  id: "r1", eventId: "e1", kind: "resource", scope: { level: "cue", id: "c1" }, title: "Wireless mic", quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: "Audio",
  ownerName: "Sam", ownerUserId: "u-sam", staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: noSource, version: 1, createdAt: ago(600), updatedAt: ago(600), removedAt: null, ...o,
});
const asg = (o: Partial<Assignment> = {}): Assignment => ({
  id: "a1", eventId: "e1", requirementId: "r1", label: "Mic 7", personId: null, mode: "manual", source: noSource, callTime: null, callLocation: null, releaseTime: null, callVersion: 1, invitedAt: null, response: null, respondedAt: null,
  issuedVersion: null, issuedAt: null, acknowledgedVersion: null, acknowledgedAt: null, version: 1, createdAt: ago(500), removedAt: null, ...o,
});
let n = 0;
// A whole-requirement confirmation records which assignments it covered (default: the default assignment a1); an assignment-bound one records that
// assignment's identity (default: the default assignment's).
const IDENT = assignmentIdentity(asg());
const ast = (o: Partial<Assertion> = {}): Assertion => {
  const bound = (o.assignmentId ?? null) !== null;
  return { id: `s${++n}`, eventId: "e1", requirementId: "r1", assignmentId: null, stage: "tested_ready", outcome: "confirmed", actorUserId: "u-sam", actorName: "Sam", at: ago(30), planVersion: 3, cueFingerprint: "fp1", assetVersion: null, note: null, expiresAt: null, assignmentIdentity: bound ? IDENT : null, covers: !bound && (o.outcome ?? "confirmed") === "confirmed" ? { a1: IDENT } : null, ...o };
};
const ctx = (o: Partial<EvalContext> = {}): EvalContext => ({ nowMs: NOW, planVersion: 3, cueFingerprints: { c1: "fp1" }, media: new Map(), ...o });
const ev = (r: Requirement, a: Assignment[], s: Assertion[], c = ctx()) => evaluateRequirement(r, a, s, c);

describe("need, assignment and readiness are different facts (KF-161)", () => {
  it("nothing assigned is NEEDED, never ready", () => expect(ev(req(), [], []).state).toBe("needed"));
  it("assigned but unconfirmed is ASSIGNED, not ready: a booked item is not a tested one", () => expect(ev(req(), [asg()], []).state).toBe("assigned"));
  it("confirmed at the required stage by a named person is READY", () => {
    const e = ev(req(), [asg()], [ast()]);
    expect(e.state).toBe("ready");
    expect(e.lastConfirmed).toMatchObject({ actorName: "Sam", stage: "tested_ready", planVersion: 3 });
  });
  it("an earlier stage (present) does not make it ready when tested_ready is required", () => {
    expect(ev(req(), [asg()], [ast({ stage: "present" }), ast({ stage: "delivered" })]).state).toBe("assigned");
  });
  it("a requirement can name a lower required stage for a simple setup (manual teams)", () => {
    expect(ev(req({ requiredStage: "present" }), [asg()], [ast({ stage: "present" })]).state).toBe("ready");
  });
  it("headcount: fewer assigned than needed is SHORT, and names never add up to coverage", () => {
    const r = req({ kind: "role", quantity: 3, title: "Stage hand" });
    const e = ev(r, [asg({ id: "a1" }), asg({ id: "a2" })], [ast({ stage: "checked_in" })]);
    expect(e.state).toBe("short");
    expect(e.shortBy).toBe(1);
    expect(ev(r, [], []).state).toBe("needed");
  });
  it("a space or a document has nobody to assign: unconfirmed it is NEEDED, confirmed it is READY, never 'assigned'", () => {
    const space = req({ kind: "space", title: "Green room" });
    expect(ev(space, [], []).state).toBe("needed");
    expect(ev(space, [], []).reasons[0]).toMatch(/Nobody has confirmed "Ready"/);
    expect(ev(space, [], [ast({ stage: "ready" })]).state).toBe("ready");
  });
  it("removed assignments do not count", () => expect(ev(req(), [asg({ removedAt: ago(1) })], [ast()]).state).toBe("needed"));
});

describe("unknown and stale are distinct and never ready (KF-164)", () => {
  it("an outside source that was never read is UNKNOWN even with an assignment", () => {
    const r = req({ source: { ...noSource, system: "Rental system", syncedAt: null } });
    const e = ev(r, [asg()], []);
    expect(e.state).toBe("unknown");
    expect(e.provenance.kind).toBe("never-synced");
  });
  it("a source that says it does not know is UNKNOWN", () => {
    expect(ev(req({ source: { ...noSource, system: "Rental system", syncedAt: ago(5), unknown: true } }), [asg()], []).state).toBe("unknown");
  });
  it("a confirmation older than the window is STALE and says how old", () => {
    const e = ev(req(), [asg()], [ast({ at: ago(60 * 30) })]);
    expect(e.state).toBe("stale");
    expect(e.reasons[0]).toMatch(/Last confirmed 30 h ago by Sam/);
  });
  it("the window is per requirement", () => {
    expect(ev(req({ staleAfterMinutes: 20 }), [asg()], [ast({ at: ago(30) })]).state).toBe("stale");
    expect(ev(req({ staleAfterMinutes: 60 }), [asg()], [ast({ at: ago(30) })]).state).toBe("ready");
  });
  it("a changed cue makes an earlier confirmation STALE", () => {
    const e = ev(req(), [asg()], [ast()], ctx({ cueFingerprints: { c1: "fp2" } }));
    expect(e.state).toBe("stale");
    expect(e.reasons.join(" ")).toMatch(/cue changed/);
  });
  it("a source that changed after the confirmation makes it STALE", () => {
    const r = req({ source: { ...noSource, system: "Rental system", syncedAt: ago(5), updatedAt: ago(10) } });
    expect(ev(r, [asg()], [ast({ at: ago(3) })]).state).toBe("ready");
    expect(ev(r, [asg()], [ast({ at: ago(60) })]).state).toBe("stale");
  });
  it("a source not read for over a day is labelled as possibly out of date", () => {
    expect(provenanceOf({ ...noSource, system: "Rental system", syncedAt: ago(60 * 40) }, NOW).kind).toBe("stale-source");
    expect(provenanceOf(noSource, NOW).kind).toBe("manual");
  });
});

describe("flags, overrides and who asserted (KF-162, KF-165, KF-167)", () => {
  it("a flag after a confirmation wins until someone confirms again", () => {
    const s1 = ast({ at: ago(60) });
    const f = ast({ outcome: "flagged", note: "Battery pack cracked", at: ago(30), actorName: "Priya" });
    expect(ev(req(), [asg()], [s1, f]).state).toBe("flagged");
    expect(ev(req(), [asg()], [s1, f, ast({ at: ago(5) })]).state).toBe("ready");
  });
  it("withdrawing a flag clears it and the earlier confirmation stands", () => {
    const s1 = ast({ at: ago(60) });
    const f = ast({ outcome: "flagged", note: "x problem", at: ago(30) });
    const w = ast({ outcome: "withdrawn", at: ago(10) });
    expect(ev(req(), [asg()], [s1, f, w]).state).toBe("assigned"); // withdrawal removes every earlier statement about that step
  });
  it("an override is its own state, keeps the underlying fact visible, and is not readiness", () => {
    const o = ast({ outcome: "override", stage: "override", note: "Backup mic on the lectern", actorName: "Owen" });
    const e = ev(req(), [], [o]);
    expect(e.state).toBe("overridden");
    expect(e.underlying).toBe("needed");
    expect(e.reasons[0]).toMatch(/Accepted by Owen: Backup mic on the lectern. Underlying state: Needed/);
    expect(isBlocking(req(), e)).toBe(false);
  });
  it("an expired override stops counting; a withdrawn one too", () => {
    expect(ev(req(), [], [ast({ outcome: "override", stage: "override", note: "ok for now", expiresAt: ago(1) })]).state).toBe("needed");
    expect(ev(req(), [], [ast({ outcome: "override", stage: "override", note: "ok for now", at: ago(20) }), ast({ outcome: "withdrawn", stage: "override", at: ago(10) })]).state).toBe("needed");
  });
  it("permissions: specialist steps need the owner or the specialist capability; overrides need override and a reason; flags need a reason", () => {
    const base = { userId: "u-x", canAssert: true, canAssertSpecialist: false, canOverride: false };
    const r = { kind: "resource" as const, ownerUserId: "u-sam" };
    expect(mayAssert(r, "tested_ready", "confirmed", null, base)).toMatchObject({ ok: false, code: "specialist_required" });
    expect(mayAssert(r, "tested_ready", "confirmed", null, { ...base, userId: "u-sam" })).toEqual({ ok: true });
    expect(mayAssert(r, "tested_ready", "confirmed", null, { ...base, canAssertSpecialist: true })).toEqual({ ok: true });
    expect(mayAssert(r, "present", "confirmed", null, base)).toEqual({ ok: true });
    expect(mayAssert(r, "present", "confirmed", null, { ...base, canAssert: false })).toMatchObject({ ok: false, code: "capability_required" });
    expect(mayAssert(r, "present", "override", "ok", base)).toMatchObject({ ok: false, code: "override_required" });
    expect(mayAssert(r, "present", "override", "x", { ...base, canOverride: true })).toMatchObject({ ok: false, code: "reason_required" });
    expect(mayAssert(r, "present", "override", "Backup in place", { ...base, canOverride: true })).toEqual({ ok: true });
    expect(mayAssert(r, "present", "flagged", "", base)).toMatchObject({ ok: false, code: "reason_required" });
    expect(mayAssert(r, "nonsense", "confirmed", null, base)).toMatchObject({ ok: false, code: "invalid_stage" });
    // withdrawing is as restricted as stating: a general asserter cannot undo a specialist step or end an accepted exception
    expect(mayAssert(r, "tested_ready", "withdrawn", null, base)).toMatchObject({ ok: false, code: "specialist_required" });
    expect(mayAssert(r, "override", "withdrawn", null, base)).toMatchObject({ ok: false, code: "override_required" });
    expect(mayAssert(r, "override", "withdrawn", null, { ...base, canOverride: true })).toEqual({ ok: true });
    expect(mayAssert(r, "present", "withdrawn", null, base)).toEqual({ ok: true });
  });
});

describe("blockers are explained (KF-163) and focused (KF-166)", () => {
  it("a critical requirement that is not ready blocks; important/optional ones do not", () => {
    const e = ev(req(), [], []);
    expect(isBlocking(req(), e)).toBe(true);
    expect(isBlocking(req({ criticality: "important" }), e)).toBe(false);
  });
  it("the explanation carries cause, cue, owner, age, evidence and next action", () => {
    const f = ast({ outcome: "flagged", note: "Cracked", at: ago(90), actorName: "Priya" });
    const r = req();
    const e = ev(r, [asg()], [f]);
    expect(explainBlocker(r, e, [f], NOW)).toMatchObject({ cause: "Priya flagged this: Cracked", cueIds: ["c1"], owner: "Sam", ageMinutes: 90, state: "flagged" });
    const b = explainBlocker(r, e, [f], NOW);
    expect(b.evidence).toMatch(/Priya flagged "Tested and ready" 1 h ago/);
    expect(b.nextAction).toMatch(/Resolve the problem/);
    const none = explainBlocker(req({ ownerName: null, ownerUserId: null }), ev(req({ ownerName: null }), [], []), [], NOW);
    expect(none.evidence).toBeNull();
    expect(none.nextAction).toMatch(/no owner named/);
  });
  it("focus puts the current cue and the next two first, other cues later, and other shows only 'elsewhere'", () => {
    const mk = (id: string, cue: string | null, level: "cue" | "show" | "event" = "cue", scope: string | null = cue) => ({ requirementId: id, title: id, kind: "resource" as const, criticality: "critical" as const, state: "needed" as const, cause: "", cueIds: cue ? [cue] : [], scope: { level, id: scope }, owner: null, ageMinutes: 0, evidence: null, nextAction: "" });
    const f = focusBlockers([mk("a", "c1"), mk("b", "c2"), mk("far", "c9"), mk("gen", null, "event", null), mk("other", "x1"), mk("othershow", null, "show", "s2")], { orderById: { c1: 1, c2: 3, c9: 9 }, currentOrder: 1, showCueIds: new Set(["c1", "c2", "c9"]), showId: "s1" });
    expect(f.imminent.map((b) => b.title)).toEqual(["a", "b"]);
    expect(f.later.map((b) => b.title)).toEqual(["far"]);
    expect(f.general.map((b) => b.title)).toEqual(["gen"]);
    expect(f.elsewhere.map((b) => b.title).sort()).toEqual(["other", "othershow"]);
  });
  it("the summary never says all covered when nothing critical is recorded", () => {
    expect(summarize([], new Map()).allCriticalCovered).toBe(false);
    const r = req();
    expect(summarize([r], new Map([[r.id, ev(r, [asg()], [ast()])]])).allCriticalCovered).toBe(true);
    expect(summarize([r], new Map([[r.id, ev(r, [asg()], [])]])).allCriticalCovered).toBe(false);
  });
});

describe("crew slots and calls (KF-174..177)", () => {
  it("unfilled roles are shown separately from people", () => {
    const r = req({ kind: "role", quantity: 4, title: "Stage hand", department: "Stage", ownerName: "Lee" });
    const slots = crewSlots([r], [asg({ label: "Ana" }), asg({ id: "a2", label: "Bo" })]);
    expect(slots[0]).toMatchObject({ required: 4, filled: 2, unfilled: 2, names: ["Ana", "Bo"], leadName: "Lee", department: "Stage" });
  });
  it("invitation, acceptance, final issue and acknowledgement are four separate steps, and the answer says which is missing", () => {
    const steps: [Partial<Assignment>, string, string | null][] = [
      [{}, "draft", "Invite them."],
      [{ invitedAt: ago(5) }, "invited", "Waiting for Mic 7 to accept or decline."],
      [{ invitedAt: ago(5), response: "accepted" }, "accepted", "Issue the final call."],
      [{ invitedAt: ago(5), response: "accepted", issuedVersion: 1 }, "issued", "Waiting for Mic 7 to acknowledge the final call."],
      [{ invitedAt: ago(5), response: "accepted", issuedVersion: 1, acknowledgedVersion: 1 }, "acknowledged", null],
      [{ invitedAt: ago(5), response: "accepted", issuedVersion: 2, callVersion: 2, acknowledgedVersion: 1 }, "reack-needed", "Waiting for Mic 7 to acknowledge the changed call."],
      [{ invitedAt: ago(5), response: "accepted", issuedVersion: 1, callVersion: 2, acknowledgedVersion: 1 }, "needs-reissue", "Issue the changed call."],
      [{ invitedAt: ago(5), response: "declined" }, "declined", "Mic 7 declined: assign someone else."],
    ];
    for (const [o, state, needed] of steps) {
      const a = asg(o);
      expect(callState(a)).toBe(state);
      expect(responseNeeded(a)).toBe(needed);
    }
  });
  it("the personal next call is the earliest unfinished one, names the response owed, and ignores declined/released calls", () => {
    const r1 = req({ id: "r1", kind: "role", title: "Camera 2" }), r2 = req({ id: "r2", kind: "role", title: "Camera 1" });
    const early = asg({ id: "ea", requirementId: "r1", callTime: ago(-60), invitedAt: ago(5), response: "accepted", issuedVersion: 1 });
    const later = asg({ id: "la", requirementId: "r2", callTime: ago(-600) });
    const released = asg({ id: "ra", requirementId: "r1", callTime: ago(300), releaseTime: ago(60) });
    const c = nextCallFor([{ assignment: later, requirement: r2 }, { assignment: early, requirement: r1 }, { assignment: released, requirement: r1 }], NOW);
    expect(c).toMatchObject({ assignmentId: "ea", role: "Camera 2", responseOwed: "acknowledge" });
    expect(nextCallFor([{ assignment: asg({ response: "declined" }), requirement: r1 }], NOW)).toBeNull();
  });
});

describe("media (KF-227..229)", () => {
  const m = (o: Partial<MediaAsset> = {}): MediaAsset => ({ id: "m1", eventId: "e1", name: "Opening video", kind: "video", version: 2, approval: "approved", approvedForVersion: 2, approvedByName: "Dee", approvedAt: ago(100), accessible: true, accessibleCheckedAt: ago(50), locationUrl: "https://x.test/v", essential: true, fallbackCachedAt: ago(200), fallbackVersion: 2, replacedAt: null, removedAt: null, updatedAt: ago(50), ...o });
  const mreq = req({ kind: "media", title: "Opening video", mediaAssetId: "m1" });
  const media = (a: MediaAsset) => new Map([[a.id, a]]);
  it("a file existing is not approval and not a test", () => {
    expect(mediaStatus(m({ approval: "unreviewed", approvedForVersion: null })).issues).toContain("unapproved");
    expect(ev(mreq, [], [], ctx({ media: media(m({ approval: "unreviewed", approvedForVersion: null })) })).state).toBe("assigned");
  });
  it("absent, replaced, rejected and inaccessible files are each named", () => {
    expect(mediaStatus(null).issues).toEqual(["absent"]);
    expect(mediaStatus(m({ removedAt: ago(1) })).issues).toEqual(["removed"]);
    expect(mediaStatus(m({ version: 3 })).issues).toContain("replaced");
    expect(mediaStatus(m({ approval: "rejected" })).issues).toContain("rejected");
    expect(ev(mreq, [], [], ctx({ media: media(m({ accessible: false })) })).state).toBe("flagged");
    expect(ev(mreq, [], [], ctx()).state).toBe("needed");
  });
  it("a tested confirmation goes STALE when the file is replaced", () => {
    const tested = ast({ assetVersion: 2 });
    expect(ev(mreq, [], [tested], ctx({ media: media(m()) })).state).toBe("ready");
    const replaced = ev(mreq, [], [tested], ctx({ media: media(m({ version: 3 })) }));
    expect(replaced.state).toBe("stale");
    expect(replaced.reasons.join(" ")).toMatch(/replaced/);
  });
  it("a confirmation that did not record the file version is not trusted", () => {
    expect(ev(mreq, [], [ast({ assetVersion: null })], ctx({ media: media(m()) })).state).toBe("stale");
  });
  it("the fallback packet shows version and age of the held copy and says when it is behind or missing", () => {
    const items = fallbackPacket([m(), m({ id: "m2", name: "Run sheet", version: 3, fallbackVersion: 2 }), m({ id: "m3", name: "Evac plan", fallbackVersion: null, fallbackCachedAt: null }), m({ id: "m4", essential: false })], NOW);
    expect(items.map((i) => [i.name, i.state])).toEqual([["Evac plan", "missing"], ["Opening video", "current"], ["Run sheet", "behind"]]);
    expect(items[1].cachedAgeMinutes).toBe(200);
  });
});


describe("coverage is judged by assignment (Batch 3 R1)", () => {
  const role = (q = 2) => req({ kind: "role", quantity: q, title: "Camera operator" });
  const two = [asg({ id: "a1", label: "Ana" }), asg({ id: "a2", label: "Bo" })];
  const ids = { a1: assignmentIdentity(two[0]), a2: assignmentIdentity(two[1]) };
  const only = (a: "a1" | "a2", o: Partial<Assertion> = {}) => ast({ stage: "checked_in", assignmentId: a, assignmentIdentity: ids[a], covers: null, ...o });
  it("one of two required people confirmed is NOT ready: it says who is still unconfirmed", () => {
    const e = ev(role(), two, [only("a1")]);
    expect(e.state).toBe("assigned");
    expect(e.reasons[0]).toBe('1 of 2 confirmed "Checked in"; not yet confirmed: Bo');
  });
  it("both confirmed individually is ready; the evidence line says all were confirmed", () => {
    const e = ev(role(), two, [only("a1"), only("a2", { at: ago(5) })]);
    expect(e.state).toBe("ready");
    expect(e.reasons[0]).toMatch(/all 2 confirmed, latest by Sam/);
  });
  it("a confirmation about a1 does not clear a2's flag; confirming a2 does", () => {
    const flag = ast({ id: "f", stage: "checked_in", outcome: "flagged", assignmentId: "a2", note: "Late", at: ago(10), assignmentIdentity: ids.a2, covers: null });
    const e = ev(role(), two, [flag, only("a1", { at: ago(1) })]);
    expect(e.state).toBe("flagged");
    expect(e.reasons[0]).toBe("Sam flagged Bo: Late");
    expect(ev(role(), two, [flag, only("a1", { at: ago(2) }), only("a2", { at: ago(1) })]).state).toBe("ready");
  });
  it("a whole-requirement flag needs EVERY target confirmed after it; one is not enough", () => {
    const whole = ast({ id: "f", stage: "checked_in", outcome: "flagged", note: "Roster wrong", at: ago(10), covers: null });
    expect(ev(role(), two, [whole, only("a1", { at: ago(1) })]).state).toBe("flagged");
    expect(ev(role(), two, [whole, only("a1", { at: ago(2) }), only("a2", { at: ago(1) })]).state).toBe("ready");
  });
  it("replacing the person in an assignment (same row, new identity) drops the old person's confirmation: stale, naming the replacement", () => {
    const replaced = [asg({ id: "a1", label: "Replacement", personId: "p-new", version: 2 })];
    const old = ast({ stage: "checked_in", assignmentId: "a1", assignmentIdentity: IDENT, covers: null });
    const e = ev(role(1), replaced, [old]);
    expect(e.state).toBe("stale");
    expect(e.reasons[0]).toMatch(/Replacement replaced someone who was confirmed/);
    // editing only the call details is not a replacement
    expect(ev(role(1), [asg({ id: "a1", callTime: ago(-5), callVersion: 2, version: 2 })], [old]).state).toBe("ready");
  });
  it("removing an assignment removes its evidence and its flag; a new person starts unconfirmed", () => {
    const flag = ast({ id: "f", stage: "checked_in", outcome: "flagged", assignmentId: "a2", note: "Late", at: ago(10), assignmentIdentity: ids.a2, covers: null });
    const e = ev(role(1), [two[0], { ...two[1], removedAt: ago(1) }], [flag, only("a1")]);
    expect(e.state).toBe("ready");
    const added = ev(role(2), [two[0], asg({ id: "a3", label: "Cy" })], [only("a1")]);
    expect(added.state).toBe("assigned");
  });
  it("a whole-requirement confirmation covers exactly the people who were assigned then: a later or replaced one is not covered", () => {
    const whole = ast({ stage: "checked_in", covers: { a1: ids.a1, a2: ids.a2 } });
    expect(ev(role(), two, [whole]).state).toBe("ready");
    const later = [...two, asg({ id: "a3", label: "Cy" })];
    const e = ev(role(3), later, [whole]);
    expect(e.state).toBe("assigned");
    expect(e.reasons[0]).toBe('2 of 3 confirmed "Checked in"; not yet confirmed: Cy');
    const swapped = [two[0], asg({ id: "a2", label: "Someone new", version: 2 })];
    expect(ev(role(), swapped, [whole]).state).toBe("stale");
  });
  it("a whole-requirement confirmation with no recorded coverage (or nobody assigned) covers nothing", () => {
    expect(ev(role(1), [asg()], [ast({ stage: "checked_in", covers: null })]).state).toBe("assigned");
    expect(ev(role(1), [], [ast({ stage: "checked_in", covers: {} })]).state).toBe("needed");
  });
  it("a requirement's accepted exception stays whole-requirement", () => {
    expect(ev(role(), two, [ast({ outcome: "override", stage: "override", note: "Short-staffed, accepted", covers: null })]).state).toBe("overridden");
  });
  it("step status is the same evidence: a withdrawn, flagged or out-of-date step is not done, and a replaced person's step is not done", () => {
    const r = req({ kind: "person" });
    const a = [asg({ id: "a1" })];
    const c = ctx();
    const done = ast({ stage: "mic_ready", at: ago(10) });
    expect(stepStatus(r, a, [done], "mic_ready", c).state).toBe("done");
    expect(stepStatus(r, a, [done, ast({ stage: "mic_ready", outcome: "withdrawn", at: ago(1), covers: null })], "mic_ready", c).state).toBe("none");
    expect(stepStatus(r, a, [done, ast({ stage: "mic_ready", outcome: "flagged", note: "Crackling", at: ago(1), covers: null })], "mic_ready", c)).toMatchObject({ state: "flagged", why: "Crackling" });
    expect(stepStatus(r, a, [ast({ stage: "mic_ready", at: ago(60 * 30) })], "mic_ready", c).state).toBe("stale");
    expect(stepStatus(r, a, [done], "mic_ready", ctx({ cueFingerprints: { c1: "fp2" } })).state).toBe("stale");
    expect(stepStatus(r, [asg({ id: "a1", label: "New presenter", version: 2 })], [done], "mic_ready", c)).toMatchObject({ state: "none", why: "The person changed after this was confirmed" });
  });
});
