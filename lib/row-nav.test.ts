import { describe, expect, it } from "vitest";
import { nextRowId } from "./row-nav";

const ids = ["a", "b", "c"];
describe("nextRowId", () => {
  it("moves down and up without wrapping", () => {
    expect(nextRowId(ids, "a", "ArrowDown")).toBe("b");
    expect(nextRowId(ids, "c", "ArrowDown")).toBeNull();
    expect(nextRowId(ids, "a", "ArrowUp")).toBeNull();
    expect(nextRowId(ids, "c", "ArrowUp")).toBe("b");
  });
  it("Home and End jump", () => {
    expect(nextRowId(ids, "b", "Home")).toBe("a");
    expect(nextRowId(ids, "b", "End")).toBe("c");
    expect(nextRowId(ids, "a", "Home")).toBeNull();
  });
  it("starts from the edge when nothing is focused", () => {
    expect(nextRowId(ids, null, "ArrowDown")).toBe("a");
    expect(nextRowId(ids, "gone", "ArrowUp")).toBe("c");
  });
  it("empty list has nowhere to go", () => {
    expect(nextRowId([], null, "ArrowDown")).toBeNull();
  });
});
