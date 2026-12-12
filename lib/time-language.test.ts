import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeTimingBasis, describeVariance, varianceWord } from "./time-language";

describe("one sign convention", () => {
  it("positive is later/longer in every kind of measure, negative is earlier/shorter, zero says so", () => {
    expect([varianceWord(5, "clock"), varianceWord(5, "schedule"), varianceWord(5, "duration")]).toEqual(["late", "behind schedule", "over"]);
    expect([varianceWord(-5, "clock"), varianceWord(-5, "schedule"), varianceWord(-5, "duration")]).toEqual(["early", "ahead of schedule", "under"]);
    expect([varianceWord(0, "clock"), varianceWord(0, "schedule"), varianceWord(0, "duration")]).toEqual(["on time", "on schedule", "as planned"]);
  });
  it("the sign is always written so the bare number is never ambiguous", () => {
    expect(describeVariance(12, "schedule")).toBe("+12m behind schedule");
    expect(describeVariance(-4, "clock")).toBe("-4m early");
    expect(describeVariance(0, "clock")).toBe("On time");
  });
  it("names what the planned times are measured against", () => {
    expect(describeTimingBasis({ kind: "issue", versionNumber: 3 })).toContain("issued version 3");
    expect(describeTimingBasis({ kind: "draft" })).toContain("unissued draft");
    expect(describeTimingBasis(null)).toContain("never change the plan");
  });
});

// SOURCE-LEVEL: the screens and exports that show variance use this module, so no surface can say "over" for a LATE start.
const root = path.resolve(__dirname, "..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === "node_modules" || n === ".next" || n.startsWith(".")) return [];
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
describe("surfaces that print variance use the shared wording", () => {
  const files = ["app", "components"].flatMap((d) => walk(path.join(root, d))).map((p) => ({ rel: path.relative(root, p), text: readFileSync(p, "utf8") }));
  it("no component writes its own 'behind schedule' / 'ahead of schedule' / 'on time' wording", () => {
    const own = files.filter((f) => /"(behind schedule|ahead of schedule)"/.test(f.text) && !f.rel.includes("time-language")).map((f) => f.rel);
    expect(own).toEqual([]);
  });
  it("the report and the live panel import the shared module", () => {
    const need = ["app/e/[eventId]/operator/cue-sheet/report/page.tsx", "components/operator/live-details-panel.tsx"];
    for (const n of need) expect(files.find((f) => f.rel === n)!.text, n).toContain("@/lib/time-language");
  });
});
