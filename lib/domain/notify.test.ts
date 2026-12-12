import { describe, expect, it } from "vitest";
import type { CueMeta, SectionMeta } from "./cue-fingerprint";
import { decide, escalationDue, impactOf, inQuietHours, type AsgLite, type ReqLite } from "./notify";

const cue = (id: string, showId: string, sectionId: string | null = null): CueMeta => ({ id, showId, showLabel: showId, title: id, order: 1, start: null, presenter: null, mic: false, inactive: false, sectionId });
const cues = { c1: cue("c1", "s1", "sec"), c2: cue("c2", "s1"), c3: cue("c3", "s2") };
const sections = { sec: { id: "sec", showId: "s1", showLabel: "s1", label: "Open", order: 1, cueIds: ["c1"], activeCueIds: ["c1"], showInactive: false } as SectionMeta };
const r = (id: string, scopeLevel: ReqLite["scopeLevel"], scopeId: string | null, o: Partial<ReqLite> = {}): ReqLite => ({ id, title: id, department: "Audio", ownerName: "Lee", ownerUserId: "u-lee", criticality: "critical", scopeLevel, scopeId, ...o });
const reqs = [r("rc", "cue", "c1"), r("rs", "section", "sec", { department: "Video", ownerUserId: null }), r("rshow", "show", "s1", { department: "Stage", ownerUserId: null }), r("rother", "cue", "c3", { department: "Lights" }), r("rev", "event", null, { department: null, ownerUserId: null })];
const asgs: AsgLite[] = [{ requirementId: "rc", label: "Ana", personUserId: "u-ana" }, { requirementId: "rother", label: "Zed", personUserId: "u-zed" }, { requirementId: "rs", label: "Hire", personUserId: null }];

describe("impactOf (KF-171)", () => {
  it("groups the requirements a cue change reaches by department; event needs always apply, other shows' do not", () => {
    const i = impactOf(["c1"], reqs, asgs, cues, sections);
    expect(i.departments.map((d) => d.department)).toEqual(["Audio", "No department", "Stage", "Video"]);
    expect(JSON.stringify(i)).not.toContain("rother");
  });
  it("names the people through their assignments and the requirement owners, once each, keeping unlinked people visible", () => {
    const i = impactOf(["c1"], reqs, asgs, cues, sections);
    expect(i.people.map((p) => p.label).sort()).toEqual(["Ana", "Hire", "Lee"]);
    expect(i.people.find((p) => p.label === "Hire")?.userId).toBeNull();
  });
  it("a section need applies only when a member cue is in the change", () => {
    expect(impactOf(["c2"], reqs, asgs, cues, sections).departments.map((d) => d.department)).not.toContain("Video");
  });
});

describe("quiet hours and outcomes (KF-126, 127)", () => {
  const at = (h: number, m = 0) => Date.parse(`2026-11-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const night = { quietStart: 22 * 60, quietEnd: 7 * 60, timezone: "UTC", escalateAfterMinutes: null };
  it("a window that crosses midnight is quiet on both sides; invalid or empty hours are never quiet", () => {
    expect(inQuietHours(at(23), night)).toBe(true);
    expect(inQuietHours(at(3), night)).toBe(true);
    expect(inQuietHours(at(12), night)).toBe(false);
    expect(inQuietHours(at(23), { ...night, quietStart: null })).toBe(false);
    expect(inQuietHours(at(23), { ...night, timezone: "Not/AZone" })).toBe(false);
  });
  it("normal messages are held until quiet hours end; urgent ones go through; no account is said plainly", () => {
    const held = decide(at(23), "normal", night, true);
    expect(held).toMatchObject({ state: "held" });
    expect(held.state === "held" && held.releaseAt).toBe(at(7) + 24 * 3_600_000);
    expect(decide(at(23), "urgent", night, true).state).toBe("delivered");
    expect(decide(at(12), "normal", night, true).state).toBe("delivered");
    expect(decide(at(12), "normal", null, false)).toMatchObject({ state: "not_deliverable", reason: expect.stringContaining("no linked account") });
  });
  it("no outcome claims the message was read or heard", () => {
    for (const o of [decide(at(12), "normal", null, true), decide(at(23), "normal", night, true), decide(at(12), "normal", null, false)]) expect(o.reason).not.toMatch(/\b(heard|read|seen)\b/i);
  });
  it("escalation is due only when configured (or urgent) and never for low priority", () => {
    expect(escalationDue(at(10), at(10, 5), null, "normal")).toBe(false);
    expect(escalationDue(at(10), at(10, 11), null, "urgent")).toBe(true);
    expect(escalationDue(at(10), at(10, 30), { ...night, escalateAfterMinutes: 20 }, "normal")).toBe(true);
    expect(escalationDue(at(10), at(11), { ...night, escalateAfterMinutes: 20 }, "low")).toBe(false);
  });
});
