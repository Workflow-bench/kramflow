import { describe, expect, it } from "vitest";
import { searchEvent, type DeletedCue, type EventCue } from "./event-search";

const cue = (id: string, sessionId: string, name: string, o: Partial<EventCue> = {}): EventCue => ({ id, sessionId, sort_order: 1, name, presenter: null, presenter_requirement: null, description: null, remarks: null, props: null, camera_angle: null, hall_lights: null, stage_lights: null, status: "confirmed", partition_id: null, ...o });
const shows = [{ id: "s1", label: "Day 1 Morning", archivedAt: null, cancelledAt: null }, { id: "s2", label: "Day 0 Old", archivedAt: "2026-01-01", cancelledAt: null }, { id: "s3", label: "Day 2", archivedAt: null, cancelledAt: "2026-02-02" }];
const base = { cues: [cue("a", "s1", "Welcome"), cue("b", "s2", "Welcome back"), cue("c", "s3", "Welcome party")], shows, deleted: [{ ...cue("d", "s1", "Welcome gone"), sessionId: "s1", trashId: "t1" } as DeletedCue], sectionLabels: new Map<string, string>() };

describe("searchEvent", () => {
  it("returns only active material by default and counts what else matched", () => {
    const r = searchEvent({ ...base, query: "welcome", include: { archived: false, cancelled: false, deleted: false } });
    expect(r.hits.map((h) => h.id)).toEqual(["a"]);
    expect(r.more).toEqual({ archived: 1, cancelled: 1, deleted: 1 });
  });
  it("includes older material only when asked, labelled and ordered after active", () => {
    const r = searchEvent({ ...base, query: "welcome", include: { archived: true, cancelled: true, deleted: true } });
    expect(r.hits.map((h) => [h.id, h.state])).toEqual([["a", "active"], ["b", "archived"], ["c", "cancelled"], ["d", "deleted"]]);
    expect(r.hits[3].trashId).toBe("t1");
  });
  it("returns cue numbers, show context and snippets", () => {
    const r = searchEvent({ ...base, cues: [cue("a", "s1", "Opening remarks", { sort_order: 12, remarks: "thank the sponsor warmly" })], query: "sponsor", include: { archived: false, cancelled: false, deleted: false } });
    expect(r.hits[0]).toMatchObject({ number: 12, showLabel: "Day 1 Morning" });
    expect(r.hits[0].fields[0].snippet.match).toBe("sponsor");
  });
  it("matches by cue number and never searches contacts", () => {
    const r = searchEvent({ ...base, cues: [{ ...cue("a", "s1", "Talk", { sort_order: 7 }), presenter_contact: "ana@example.com" } as EventCue], query: "#7", include: { archived: false, cancelled: false, deleted: false } });
    expect(r.hits).toHaveLength(1);
    expect(searchEvent({ ...base, cues: [{ ...cue("a", "s1", "Talk"), presenter_contact: "ana@example.com" } as EventCue], query: "ana@example.com", include: { archived: true, cancelled: true, deleted: true } }).hits).toHaveLength(0);
  });
  it("an empty query returns nothing", () => {
    expect(searchEvent({ ...base, query: "  ", include: { archived: true, cancelled: true, deleted: true } }).hits).toEqual([]);
  });
});
