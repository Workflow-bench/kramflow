import { describe, expect, it } from "vitest";
import { describeCallChange } from "./call-change";

const base = { callTime: "2026-11-01T08:00:00Z", callLocation: "Stage door", releaseTime: "2026-11-01T17:00:00Z" };
describe("describeCallChange", () => {
  it("names old and new for a time change and asks for acknowledgement", () => {
    const c = describeCallChange(base, { ...base, callTime: "2026-11-01T09:30:00Z" }, "UTC")!;
    expect(c.reackRequired).toBe(true);
    expect(c.changes[0]).toContain("Call time:");
    expect(c.changes[0]).toContain("08:00 UTC");
    expect(c.changes[0]).toContain("09:30 UTC");
    expect(c.sentence).toContain("Please acknowledge");
  });
  it("a place change needs acknowledging; a release-only change does not", () => {
    expect(describeCallChange(base, { ...base, callLocation: "Loading dock" })).toMatchObject({ reackRequired: true, changes: ["Place: Stage door → Loading dock"] });
    expect(describeCallChange(base, { ...base, releaseTime: "2026-11-01T18:00:00Z" })).toMatchObject({ reackRequired: false });
  });
  it("unchanged is null and unset values are said, not blank", () => {
    expect(describeCallChange(base, { ...base })).toBeNull();
    expect(describeCallChange({ ...base, callLocation: null }, { ...base, callLocation: "Hall B" })!.changes[0]).toBe("Place: not set → Hall B");
  });
});
