import { describe, expect, it } from "vitest";
import { describeInsertion, describeMoved, insertionAfterMove } from "./reorder-preview";

const names = ["A", "B", "C", "D"];
describe("reorder preview", () => {
  it("names the neighbours after a move down", () => {
    const i = insertionAfterMove(names, 0, 2)!;
    expect(i).toEqual({ position: 3, total: 4, after: "C", before: "D" });
    expect(describeInsertion("A", i)).toBe("A would be position 3 of 4, between C and D.");
  });
  it("handles the start and the end", () => {
    expect(describeInsertion("D", insertionAfterMove(names, 3, 0)!)).toBe("D would be position 1 of 4, before A, at the start.");
    expect(describeInsertion("A", insertionAfterMove(names, 0, 3)!)).toBe("A would be position 4 of 4, after D, at the end.");
  });
  it("a single item is alone; out-of-range is null", () => {
    expect(describeInsertion("A", insertionAfterMove(["A"], 0, 0)!)).toContain("alone");
    expect(insertionAfterMove(names, 0, 9)).toBeNull();
  });
  it("past tense for the result", () => {
    expect(describeMoved("B", insertionAfterMove(names, 1, 0)!)).toContain("is now position 1 of 4");
  });
});
