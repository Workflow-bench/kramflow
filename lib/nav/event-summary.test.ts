import { describe, expect, it } from "vitest";
import { eventDetail, toMeta } from "./event-summary";

describe("event summary helpers", () => {
  it("toMeta accepts a real event and rejects anything without an id and a name", () => {
    expect(toMeta({ id: "e1", name: " Gala ", event_date: "2026-11-20", venue: "Hall", created_at: "2026-10-01T00:00:00Z" })).toEqual({ id: "e1", name: "Gala", date: "2026-11-20", venue: "Hall", createdAt: "2026-10-01T00:00:00Z" });
    expect(toMeta({ id: "e1" })).toBeNull();
    expect(toMeta({ name: "x" })).toBeNull();
    expect(toMeta(null)).toBeNull();
    expect(toMeta("nope")).toBeNull();
    expect(toMeta({ id: "e1", name: "  " })).toBeNull();
  });
  it("tells same-named events apart with their own date and venue, then with the creation date, and never invents anything", () => {
    const a = toMeta({ id: "a", name: "Untitled Event", event_date: "2026-12-01", venue: "Annex" })!;
    const b = toMeta({ id: "b", name: "Untitled Event", created_at: "2026-10-02T10:00:00Z" })!;
    const c = toMeta({ id: "c", name: "Untitled Event" })!;
    expect(eventDetail(a, 3)).toBe("Dec 1, 2026 · Annex");
    expect(eventDetail(b, 3)).toBe("Created Oct 2, 2026");
    expect(eventDetail(c, 3)).toBeNull(); // nothing real to say: nothing is made up
    expect(eventDetail(b, 1)).toBeNull(); // a unique name needs no extra line
    expect(eventDetail(toMeta({ id: "d", name: "X", venue: "Only venue" })!, 1)).toBe("Only venue");
  });
});
