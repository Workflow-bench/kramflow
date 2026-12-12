import { describe, expect, it } from "vitest";
import { DEFAULT_FORMAT, describeFormat, formatStyle, isDefaultFormat, normalizeFormat } from "./format";

describe("normalizeFormat (KF-246)", () => {
  it("anything becomes a valid format; unknown keys vanish; one bad field falls back alone", () => {
    expect(normalizeFormat(null)).toEqual(DEFAULT_FORMAT);
    expect(normalizeFormat("x")).toEqual(DEFAULT_FORMAT);
    expect(normalizeFormat([])).toEqual(DEFAULT_FORMAT);
    expect(normalizeFormat({ fontScale: 1.5, contrast: "neon", mirror: "yes", evil: "url(javascript:x)", aspect: "4:3" })).toEqual({ ...DEFAULT_FORMAT, fontScale: 1.5, aspect: "4:3" });
    expect(normalizeFormat({ fontScale: 99 }).fontScale).toBe(1);
  });
  it("round-trips a valid choice", () => {
    const f = { fontScale: 2, contrast: "high", aspect: "21:9", mirror: true, spacing: "loose" } as const;
    expect(normalizeFormat(f)).toEqual(f);
    expect(isDefaultFormat(normalizeFormat(f))).toBe(false);
    expect(isDefaultFormat(DEFAULT_FORMAT)).toBe(true);
  });
});
describe("formatStyle", () => {
  it("text always wraps; scale, frame, mirror and contrast only come from the closed set", () => {
    const s = formatStyle({ fontScale: 1.5, contrast: "high", aspect: "16:9", mirror: true, spacing: "loose" });
    expect(s.style).toMatchObject({ fontSize: "150%", overflowWrap: "anywhere", transform: "scaleX(-1)", aspectRatio: "16 / 9" });
    expect(s.className).toBe("gap-14");
    expect(formatStyle(DEFAULT_FORMAT).style).toEqual({ fontSize: "100%", overflowWrap: "anywhere" });
  });
  it("describes itself in words", () => {
    expect(describeFormat(DEFAULT_FORMAT)).toBe("default formatting");
    expect(describeFormat({ ...DEFAULT_FORMAT, fontScale: 1.25, mirror: true })).toBe("text 125%, mirrored");
  });
});
