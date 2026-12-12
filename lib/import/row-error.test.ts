import { describe, expect, it } from "vitest";
import { describeRowError, fieldLabel } from "./row-error";

describe("import problems name row, field and reason (KF-084)", () => {
  it("names the field when the server supplied it", () => {
    expect(describeRowError({ index: 4, name: "Opening", errors: ["Duration can't be negative"], fields: ["duration"] })).toBe("Row 5 (Opening): Duration: Duration can't be negative");
    expect(describeRowError({ index: 0, name: "", errors: ["Name is required", "Bad status"], fields: ["name", "status"] })).toBe("Row 1 (untitled): Name: Name is required; Status: Bad status");
  });
  it("still reads for an older answer with no fields, and for a whole-row problem", () => {
    expect(describeRowError({ index: 1, name: "X", errors: ["Something"] })).toBe("Row 2 (X): Something");
    expect(describeRowError({ index: 1, name: "X", errors: ["Whole row"], fields: [""] })).toBe("Row 2 (X): Whole row");
  });
  it("labels an unknown key readably", () => {
    expect(fieldLabel("start_time")).toBe("Start time");
    expect(fieldLabel("some_new_field")).toBe("Some new field");
  });
});
