import { describe, expect, it } from "vitest";
import { explainDisabled } from "./disabled-reason";

describe("explainDisabled (KF-042)", () => {
  it("enabled when nothing is in the way", () => { expect(explainDisabled({})).toEqual({ disabled: false, reason: null, nextStep: null }); });
  it("names one cause in a fixed priority, with a next step", () => {
    expect(explainDisabled({ busy: true, needsPermission: "edit" }).reason).toContain("Working");
    expect(explainDisabled({ needsPermission: "issue a version", needsLease: true })).toMatchObject({ reason: "You don't have permission to issue a version.", nextStep: expect.stringContaining("owner") });
    expect(explainDisabled({ needsLease: true, needsSavedVersion: true }).reason).toContain("controller");
    expect(explainDisabled({ needsSavedVersion: true, blockers: 2 }).nextStep).toBe("Save, then try again.");
    expect(explainDisabled({ blockers: 1 }).reason).toBe("1 blocker is still open.");
    expect(explainDisabled({ blockers: 3 }).reason).toBe("3 blockers are still open.");
    expect(explainDisabled({ missing: ["a name", "a day"] })).toMatchObject({ reason: "Still needed: a name, a day.", nextStep: "Fill in a name." });
  });
  it("an empty list of missing things or zero blockers does not disable", () => { expect(explainDisabled({ missing: [], blockers: 0 }).disabled).toBe(false); });
});
