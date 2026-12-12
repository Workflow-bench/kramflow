import { describe, expect, it } from "vitest";
import { handoverBrief } from "./handover";
import { executiveOverview } from "./executive";
import { buildInsight } from "@/lib/server/insight-data";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

// B01: each source's state reaches the final statement. Only a source that was READ may say "none"; an unreadable or untracked source says so beside the claim it affects.
const NOW = Date.parse("2026-11-06T10:00:00Z");
const section = (b: { sections: { title: string; lines: string[] }[] }, t: string) => b.sections.find((s) => s.title === t)!.lines;
const item = (id: string, n: number, title: string) => ({ id, order: n, type: "item", title, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
const session = { id: "s1", sheetName: "a", eventName: "E", dayLabel: "D", sessionLabel: "Main", partitions: [], items: [item("c1", 1, "Opening"), item("c2", 2, "Keynote")] };
function ctx(role: "owner" | "viewer", fake: ReturnType<typeof makeReadinessFake>, sessions: unknown[] = [session]) {
  return { client: fake.client, grants: [{ role, scope: { kind: "event", id: "event-a" } }], sessions, ctx: { eventId: "event-a", userId: "u", actorName: "Ana", nowIso: "2026-11-06T10:00:00Z", planVersion: null } } as never;
}
const liveRow = (over: Record<string, unknown> = {}) => ({ event_id: "event-a", active_session_id: "s1", progress_by_session: { s1: { currentOrder: 1 } }, controller_id: null, controller_claimed_at: null, ...over });

describe("handoverBrief source states (B01)", () => {
  const base = { current: null, next: [], blockers: [], openIssues: [], pendingChanges: [], heldCues: [], controlHolder: null, generatedBy: "Ana" };
  it("known-empty sources may say none", () => {
    const b = handoverBrief(base);
    expect(b.headline).toBe("Nothing is running. 0 critical needs not ready. 0 open issues.");
    expect(section(b, "Open issues")).toEqual(["None recorded."]);
    expect(section(b, "Held cues")).toEqual(["None."]);
  });
  it("each unreadable source is named beside its own statement and nowhere does it read as none", () => {
    const live = handoverBrief({ ...base, sources: { live: "unknown" } });
    expect(live.headline).toContain("Where the show is: not known.");
    expect(live.headline).not.toContain("Nothing is running");
    expect(section(live, "On air now")[0]).toMatch(/^Not known:/);
    expect(section(live, "Next")[0]).toMatch(/^Not known:/);
    const ready = handoverBrief({ ...base, sources: { readiness: "unknown" } });
    expect(ready.headline).toContain("Critical needs: not known.");
    expect(ready.headline).not.toContain("0 critical");
    expect(section(ready, "Critical needs not ready")[0]).toMatch(/^Not known:/);
    const rec = handoverBrief({ ...base, sources: { records: "unknown" } });
    expect(rec.headline).toContain("Open issues: not known.");
    expect(section(rec, "Open issues")[0]).toMatch(/^Not known:/);
    expect(section(rec, "On air now")).toEqual(["Nothing is running."]); // an unrelated known source is still said
  });
  it("held cues and unconfirmed changes with no source are 'not tracked' in the headline and their own sections", () => {
    const b = handoverBrief({ ...base, sources: { pendingChanges: "not-tracked", heldCues: "not-tracked" } });
    expect(b.headline).toContain("Unconfirmed plan changes and held cues: not tracked here.");
    expect(section(b, "Held cues")[0]).toMatch(/^Not tracked here:/);
    expect(section(b, "Plan changes not yet confirmed")[0]).toMatch(/^Not tracked here:/);
    expect(JSON.stringify(b)).not.toMatch(/"None\."/);
  });
  it("positive known data is listed; a partial records read says at least, and long lists say how many are not shown", () => {
    const b = handoverBrief({ ...base, current: { id: "c", name: "Keynote" }, openIssues: Array.from({ length: 10 }, (_, i) => ({ id: String(i), text: `Issue ${i}` })), sources: { records: "partial" } });
    expect(b.headline).toContain("At least 10 open issues.");
    expect(section(b, "Open issues")).toContain("2 more are not listed here.");
    expect(section(b, "Open issues").join(" ")).toContain("may be more");
  });
});

describe("executiveOverview source states (B01)", () => {
  const base = { criticalNotReady: [], approvals: [], openIncidents: [], forecast: { plannedEnd: null, predictedEnd: null, basis: "none" as const }, financeLink: null };
  it("no tracked source for approval requests: not 0 waiting", () => {
    const o = executiveOverview({ ...base, sources: { approvalRequests: "not-tracked" } });
    expect(o.approvalsTracked).toBe(false);
    expect(o.headline).toContain("Approval requests waiting: not tracked here.");
    expect(o.headline).not.toMatch(/0 approvals/);
  });
  it("unreadable readiness and records never become zero risks", () => {
    const o = executiveOverview({ ...base, sources: { readiness: "unknown", records: "unknown", approvalRequests: "not-tracked" } });
    expect(o.headline).toContain("Risks: not known");
    expect(o.riskNote).toMatch(/^Not known:/);
    const only = executiveOverview({ ...base, openIncidents: [{ id: "i", severity: "major", summary: "Power", owner: "Bo" }], sources: { readiness: "unknown" } });
    expect(only.risks).toHaveLength(1);
    expect(only.riskNote).toMatch(/incomplete.*readiness couldn't be read/);
  });
  it("a fully read, genuinely empty source has no gap note; truncation is stated", () => {
    expect(executiveOverview(base).riskNote).toBeNull();
    expect(executiveOverview(base).headline).toBe("0 risks, 0 approvals waiting.");
    const many = executiveOverview({ ...base, criticalNotReady: Array.from({ length: 12 }, (_, i) => ({ title: `T${i}`, owner: null, cause: "c" })) });
    expect(many.risks).toHaveLength(10);
    expect(many.riskNote).toContain("2 more risks are not listed");
  });
});

describe("buildInsight source states against the in-memory database (B01)", () => {
  const seed = (f: ReturnType<typeof makeReadinessFake>) => f.seed("live_state", [liveRow()]);
  const line = (r: Awaited<ReturnType<typeof buildInsight>>, t: string) => section(r.handover!, t);
  it("genuine known data: everything read, headline and sections are true statements; held/changes/approval requests are not tracked", async () => {
    const f = makeReadinessFake(); seed(f);
    f.seed("ops_records", [{ id: "x1", event_id: "event-a", kind: "exception", state: "open", data: { summary: "Door jammed" }, removed_at: null }]);
    const r = await buildInsight(ctx("owner", f), NOW);
    expect(r.handover!.headline).toContain("On air: Opening.");
    expect(r.handover!.headline).toContain("1 open issue.");
    expect(line(r, "Open issues")).toEqual(["Door jammed"]);
    expect(line(r, "Next")).toEqual(["Keynote"]);
    expect(line(r, "Held cues")[0]).toMatch(/^Not tracked here/);
    expect(r.handover!.headline).toContain("not tracked here");
    expect(r.executive!.approvalsTracked).toBe(false);
    expect(r.executive!.headline).toContain("not tracked here");
    expect(r.recordedApprovals).toEqual([]); // recorded approvals stay a separate, readable fact
    expect(r.unavailable.join(" ")).toContain("not yet confirmed");
  });
  it("known and empty: no records is said as none recorded; nothing running is said when live_state says no show", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow({ active_session_id: null, progress_by_session: {} })]);
    const r = await buildInsight(ctx("viewer", f), NOW);
    expect(line(r, "Open issues")).toEqual(["None recorded."]);
    expect(line(r, "On air now")).toEqual(["Nothing is running."]);
    expect(r.executive).toBeNull();
  });
  it("live_state failing alone: live position unknown, readiness and records still reported", async () => {
    const f = makeReadinessFake(); f.failing.add("live_state");
    const r = await buildInsight(ctx("viewer", f), NOW);
    expect(r.handover!.headline).toContain("Where the show is: not known.");
    expect(r.handover!.headline).not.toContain("Nothing is running");
    expect(line(r, "Next")[0]).toMatch(/^Not known:/);
    expect(line(r, "Open issues")).toEqual(["None recorded."]);
    expect(line(r, "Critical needs not ready")[0]).toMatch(/^No critical blockers/);
  });
  it("requirements failing alone: critical needs unknown, nothing else is lost", async () => {
    const f = makeReadinessFake(); seed(f); f.failing.add("requirements");
    const r = await buildInsight(ctx("owner", f), NOW);
    expect(r.handover!.headline).toContain("Critical needs: not known.");
    expect(r.handover!.headline).toContain("On air: Opening.");
    expect(r.executive!.riskNote).toMatch(/readiness couldn't be read/);
  });
  it("ops_records failing alone: open issues and incidents unknown, not 'none recorded'", async () => {
    const f = makeReadinessFake(); seed(f); f.failing.add("ops_records");
    const r = await buildInsight(ctx("owner", f), NOW);
    expect(line(r, "Open issues")[0]).toMatch(/^Not known:/);
    expect(r.handover!.headline).toContain("Open issues: not known.");
    expect(r.executive!.riskNote).toMatch(/coordination records couldn't be read/);
    expect(r.executive!.risks).toEqual([]);
  });
  it("all sources failing: no statement reads as an all-clear (the Codex counterexample, positively)", async () => {
    const f = makeReadinessFake(); for (const t of ["live_state", "requirements", "ops_records"]) f.failing.add(t);
    const r = await buildInsight(ctx("owner", f), NOW);
    const all = JSON.stringify(r.handover) + JSON.stringify(r.executive?.headline);
    expect(r.handover!.headline).not.toMatch(/Nothing is running|0 critical|0 open/);
    expect(all).not.toMatch(/None recorded|"None\."|No later cues/);
    expect(r.executive!.headline).toContain("Risks: not known");
    expect(r.handover!.takesControl).toBe(false);
  });
  it("readiness not installed: 'not tracked', never zero critical needs", async () => {
    const f = makeReadinessFake(); seed(f); f.missing.add("requirements");
    const r = await buildInsight(ctx("viewer", f), NOW);
    expect(line(r, "Critical needs not ready")[0]).toMatch(/^Not tracked here/);
    expect(r.handover!.headline).toContain("Critical needs: not known.");
  });
  it("an active show missing from the readable plan, or no recorded current cue, is not described as 'nothing next'", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow({ progress_by_session: {} })]);
    const noCue = await buildInsight(ctx("viewer", f), NOW);
    expect(line(noCue, "Next")[0]).toMatch(/^Not known:/);
    const g = makeReadinessFake(); seed(g);
    const noPlan = await buildInsight(ctx("viewer", g, []), NOW);
    expect(noPlan.handover!.headline).toContain("Where the show is: not known.");
  });
  it("the record read is capped: a full page says partial, and open-issue counts say at least", async () => {
    const f = makeReadinessFake(); seed(f);
    f.seed("ops_records", Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, event_id: "event-a", kind: "exception", state: "open", data: { summary: `E${i}` }, removed_at: null })));
    const r = await buildInsight(ctx("owner", f), NOW);
    expect(r.handover!.headline).toContain("At least 200 open issues.");
    expect(r.unavailable.join(" ")).toContain("first 200 coordination records");
    expect(r.executive!.riskNote).toMatch(/incomplete|Not known/);
  });
});

describe("buildInsight: a recorded live pointer that the plan cannot resolve (B01 residual)", () => {
  const head = (r: Awaited<ReturnType<typeof buildInsight>>) => r.handover!.headline;
  const sec = (r: Awaited<ReturnType<typeof buildInsight>>, t: string) => section(r.handover!, t);
  const notIdle = (r: Awaited<ReturnType<typeof buildInsight>>) => {
    expect(head(r)).toContain("Where the show is: not known.");
    expect(head(r)).not.toContain("Nothing is running");
    expect(sec(r, "On air now")[0]).toMatch(/^Not known:/);
    expect(sec(r, "Next")[0]).toMatch(/^Not known:/);
    expect(JSON.stringify(r.handover)).not.toMatch(/Nothing is running|No later cues/);
  };
  it("recorded order absent from the plan (out of range or renumbered): not known, with the reason; other known facts kept", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow({ progress_by_session: { s1: { currentOrder: 999 } } })]);
    const r = await buildInsight(ctx("viewer", f), NOW);
    notIdle(r);
    expect(r.unavailable.join(" ")).toContain("cue 999");
    expect(sec(r, "Open issues")).toEqual(["None recorded."]);
  });
  it("recorded current cue cut in the plan: not known, never idle", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow()]);
    const cut = { ...session, items: [{ ...session.items[0], status: "cut" }, session.items[1]] };
    notIdle(await buildInsight(ctx("viewer", f, [cut]), NOW));
  });
  it("recorded current cue removed from the plan (the row is gone): not known", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow()]);
    notIdle(await buildInsight(ctx("viewer", f, [{ ...session, items: [session.items[1]] }]), NOW));
  });
  it("active show with no recorded current position: not known, not idle", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow({ progress_by_session: {} })]);
    const r = await buildInsight(ctx("viewer", f), NOW);
    notIdle(r);
    expect(r.unavailable.join(" ")).toContain("current cue isn't recorded");
  });
  it("controls: a valid current cue is named with what is next; an explicit no-active-show record is known idle", async () => {
    const f = makeReadinessFake(); f.seed("live_state", [liveRow()]);
    const ok = await buildInsight(ctx("viewer", f), NOW);
    expect(head(ok)).toContain("On air: Opening.");
    expect(sec(ok, "Next")).toEqual(["Keynote"]);
    expect(ok.unavailable.join(" ")).not.toContain("live position can't be described");
    const g = makeReadinessFake(); g.seed("live_state", [liveRow({ active_session_id: null, progress_by_session: {} })]);
    const idle = await buildInsight(ctx("viewer", g), NOW);
    expect(head(idle)).toContain("Nothing is running.");
    expect(sec(idle, "On air now")).toEqual(["Nothing is running."]);
  });
});
