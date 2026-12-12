import { describe, expect, it } from "vitest";
import { resourceSections } from "./resource-checks";

const now = Date.parse("2026-11-01T12:00:00Z");
describe("resourceSections", () => {
  it("flags a late delivery, an out-of-service serialized unit (with what is still usable), a consumable at zero and a substitution awaiting review", () => {
    const s = resourceSections([
      { id: "1", kind: "delivery_milestone", state: "pending", data: { resource: "Truss", dueAt: "2026-11-01T09:00:00Z" } },
      { id: "2", kind: "resource_item", state: null, data: { label: "SM58", mode: "serialized", serial: "SN1" } },
      { id: "3", kind: "resource_item", state: null, data: { label: "SM58", mode: "serialized", serial: "SN2" } },
      { id: "4", kind: "maintenance_signal", state: "out_of_service", data: { resource: "SN2" } },
      { id: "5", kind: "resource_item", state: null, data: { label: "Batteries", mode: "bulk", quantity: 0, consumable: true } },
      { id: "6", kind: "substitution", state: "proposed", data: { original: "SM58", substitute: "SM57" } },
    ], now);
    const by = Object.fromEntries(s.map((x) => [x.title, x.items]));
    expect(by["Late deliveries"][0]).toContain("Truss");
    expect(by["Out of service"][0]).toBe("SN2 is out of service; 1 SM58 still usable.");
    expect(by["Consumables at zero"][0]).toBe("Batteries: consumable at zero.");
    expect(by["Substitutions awaiting review"]).toHaveLength(1);
  });
  it("is empty when nothing needs flagging", () => {
    expect(resourceSections([{ id: "1", kind: "delivery_milestone", state: "delivered", data: { resource: "Truss", dueAt: "2026-10-01T09:00:00Z" } }], now)).toEqual([]);
  });
});

import { backstageSections } from "./resource-checks";
describe("backstageSections (KF-201)", () => {
  it("lists blocked and not-yet-cleared turnarounds with the cue names and the turnaround time", () => {
    const titles: Record<string, string> = { c1: "Opening video", c2: "Panel" };
    const s = backstageSections([
      { id: "1", kind: "stage_clear", state: "blocked", data: { fromCue: "c1", toCue: "c2", what: "Piano off stage", turnaroundMinutes: 5 } },
      { id: "2", kind: "stage_clear", state: "pending", data: { fromCue: "c2", toCue: "c3", what: "Chairs reset" } },
      { id: "3", kind: "stage_clear", state: "cleared", data: { fromCue: "c0", toCue: "c1", what: "Sound check" } },
    ], (id) => titles[id]);
    expect(s.map((x) => x.title)).toEqual(["Blocked", "Not cleared yet"]);
    expect(s[0].items[0]).toBe("Before Panel: Piano off stage (after Opening video, 5 min turnaround).");
    expect(s[1].items[0]).toBe("Before c3: Chairs reset (after Panel).");
  });
  it("is empty when everything is cleared", () => {
    expect(backstageSections([{ id: "3", kind: "stage_clear", state: "cleared", data: { fromCue: "a", toCue: "b", what: "x" } }])).toEqual([]);
  });
});

import { collabSections } from "./resource-checks";
describe("collabSections (KF-169, 170)", () => {
  const nowMs = Date.parse("2026-11-01T12:00:00Z");
  it("flags overdue and unowned tasks, exceptions open for a while (with their age), waiting proposals and open comment threads", () => {
    const s = collabSections([
      { id: "1", kind: "task", state: "open", data: { title: "Call venue", owner: "Lee", dueAt: "2026-11-01T09:00:00Z" } },
      { id: "2", kind: "task", state: "doing", data: { title: "Print passes" } },
      { id: "3", kind: "task", state: "done", data: { title: "Done thing", dueAt: "2026-10-01T00:00:00Z" } },
      { id: "4", kind: "exception", state: "open", data: { summary: "Mic failed in Opening", owner: "Sam" }, createdAt: "2026-11-01T09:00:00Z" } as never,
      { id: "5", kind: "exception", state: "closed", data: { summary: "old" } },
      { id: "6", kind: "proposal", state: "open", data: { field: "remarks", proposed: "New note" } },
      { id: "7", kind: "comment", state: "open", data: { body: "?", targetKind: "cue", targetId: "c1" } },
      { id: "8", kind: "comment", state: "open", data: { body: "reply", parentId: "7" } },
    ] as never, nowMs);
    const by = Object.fromEntries(s.map((x) => [x.title, x.items]));
    expect(by["Overdue tasks"]).toHaveLength(1);
    expect(by["Tasks with no owner"]).toEqual(["Print passes: nobody owns it."]);
    expect(by["Open exceptions"][0]).toContain("open 3 h");
    expect(by["Proposals waiting"]).toHaveLength(1);
    expect(by["Unresolved comments"]).toEqual(["1 comment thread still open."]);
  });
  it("is empty when nothing is open", () => {
    expect(collabSections([], nowMs)).toEqual([]);
  });
});

import { mediaSections } from "./resource-checks";
describe("mediaSections (KF-230, 232, 233, 234)", () => {
  const nowMs = Date.parse("2026-11-10T12:00:00Z");
  it("flags unchecked links, waiting acknowledgements, retention due and untested media", () => {
    const s = mediaSections([
      { id: "d1", kind: "tech_doc", state: "approved", data: { title: "Stage plot", version: "2", url: "https://drive.google.com/x", requiresAck: ["Ana", "Bo"], retainUntil: "2026-11-01T00:00:00Z", sensitive: true } },
      { id: "a1", kind: "doc_ack", state: null, data: { docId: "d1", version: "2", label: "Ana" } },
      { id: "m1", kind: "media_tech", state: null, data: { assetId: "abcdef123456", destination: "main_screen", preload: "loaded" } },
      { id: "m2", kind: "media_tech", state: null, data: { assetId: "tested-one", destination: "main_screen", preload: "tested" } },
    ], nowMs);
    const by = Object.fromEntries(s.map((x) => [x.title, x.items]));
    expect(by["Links to check"][0]).toContain("Google Drive");
    expect(by["Waiting for acknowledgement"]).toEqual(["Stage plot v2: waiting for Bo."]);
    expect(by["Past retention"][0]).toContain("(sensitive)");
    expect(by["Media not tested"]).toHaveLength(1);
  });
});
