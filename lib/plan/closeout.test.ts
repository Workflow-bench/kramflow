import { describe, expect, it } from "vitest";
import { closeoutOf } from "./closeout";

describe("closeoutOf (KF-148)", () => {
  it("orders incidents by severity then time, separates open from closed exceptions, and lists unresolved rehearsal notes", () => {
    const c = closeoutOf([
      { id: "1", kind: "incident", state: null, data: { at: "2026-11-01T10:05:00Z", severity: "minor", summary: "Late mic" } },
      { id: "2", kind: "incident", state: null, data: { at: "2026-11-01T10:20:00Z", severity: "stop", summary: "Power loss" } },
      { id: "3", kind: "exception", state: "open", data: { summary: "Replacement mic not logged" } },
      { id: "4", kind: "exception", state: "closed", data: { summary: "Door delay" } },
      { id: "5", kind: "rehearsal_note", state: "open", data: { note: "Cue 4 ran 3 min over", cueId: "c4" } },
      { id: "6", kind: "rehearsal_note", state: "resolved", data: { note: "fixed", cueId: "c1" } },
    ]);
    expect(c.incidents.map((i) => i.summary)).toEqual(["Power loss", "Late mic"]);
    expect(c.openExceptions.map((e) => e.summary)).toEqual(["Replacement mic not logged"]);
    expect(c.closedExceptions.map((e) => e.summary)).toEqual(["Door delay"]);
    expect(c.openRehearsalNotes).toHaveLength(1);
    expect(c.empty).toBe(false);
  });
  it("nothing recorded is said as empty, so the page can say 'nothing recorded' rather than 'nothing happened'", () => {
    expect(closeoutOf([]).empty).toBe(true);
  });
});
