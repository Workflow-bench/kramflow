import { describe, expect, it } from "vitest";
import { classifyVersion } from "./realtime-gap";

describe("realtime ordering", () => {
  it("judges each incoming version against the one held", () => {
    expect(classifyVersion(null, 5)).toBe("first");
    expect(classifyVersion(5, 6)).toBe("next");
    expect(classifyVersion(5, 5)).toBe("same");
    expect(classifyVersion(5, 4)).toBe("stale");
    expect(classifyVersion(5, 8)).toBe("gap");
    expect(classifyVersion(5, undefined)).toBe("unversioned");
    expect(classifyVersion(5, Number.NaN)).toBe("unversioned");
    expect(classifyVersion(5, "6")).toBe("unversioned");
  });
});
