import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-091: the rules that make a long printed cue sheet paginate well, checked in the print page's own markup. This is a CONTRACT check (the rules are present), not a
// rendering test: whether Chromium honours them over 200 rows is the mounted print check listed in the handoff.
const src = readFileSync(join(process.cwd(), "app/e/[eventId]/operator/cue-sheet/print/page.tsx"), "utf8");
describe("print pagination contract (KF-091)", () => {
  it("repeats the column headings, with the session name, on every page", () => {
    expect(src).toContain("[display:table-header-group]");
    expect(src).toMatch(/hidden print:table-row[\s\S]{0,300}session\.dayLabel/);
  });
  it("keeps one cue whole on a page, and a section label in the same unit as its first cue (no orphaned label)", () => {
    expect(src).toMatch(/<tbody key=\{item\.id\} className="print:break-inside-avoid">/);
    const unit = src.slice(src.indexOf("<tbody key={item.id}"), src.indexOf("</tbody>", src.indexOf("<tbody key={item.id}")));
    expect(unit).toContain("showSectionHeader && label");
  });
  it("wraps long and unbroken text instead of clipping or overflowing the page", () => {
    expect(src).toContain("table-fixed");
    expect((src.match(/\[overflow-wrap:anywhere\]/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
  it("starts each session on a new page", () => {
    expect(src).toContain("print:break-before-page");
  });
});
