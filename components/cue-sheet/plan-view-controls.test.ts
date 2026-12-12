import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { searchCues, searchTerms, summarizeSearch } from "@/lib/cue-search";
import { buildBulkPreview } from "@/lib/bulk-preview";
import { MatchSnippets, SearchScope } from "./search-scope";
import { BulkPreviewView } from "./bulk-edit-panel";

// Rendered markup of the new Plan view controls, plus a source audit of how the
// Plan page wires them. Interaction (focus, keyboard, storage) is covered by the
// mounted browser run recorded in the handoff.

const text = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const cue = (id: string, n: number, over: Record<string, unknown> = {}) => ({
  id, sort_order: n, name: `Cue ${id}`, presenter: null, presenter_requirement: null, description: null, remarks: null, props: null,
  camera_angle: null, hall_lights: null, stage_lights: null, status: "confirmed", partition_id: "p1", ...over,
});

describe("search strip and snippets", () => {
  const cues = [cue("a", 1, { remarks: "Bring the red microphone to the lectern" }), cue("b", 2), cue("c", 3, { name: "Mic check" })];
  const m = searchCues(cues, "microphone lectern", new Map([["p1", "Opening"]]));
  it("shows active terms, match logic, how many are hidden and the scope", () => {
    const html = renderToStaticMarkup(createElement(SearchScope, { summary: summarizeSearch("microphone lectern", Object.keys(m).length, cues.length), scopeId: "s", onRemoveTerm: () => {}, onClear: () => {} }));
    const out = text(html);
    expect(out).toContain("Cues must match all of these");
    expect(html).toContain('aria-label="Remove search term microphone"');
    expect(html).toContain('aria-label="Remove search term lectern"');
    expect(out).toContain("Showing 1 of 3 cues; 2 are hidden by this search.");
    expect(out).toContain("Clear search");
    expect(out).toContain("Contact details are never searched.");
    expect(html).toContain('role="status"');
  });
  it("explains a match found only in a note, with the matched words marked", () => {
    const html = renderToStaticMarkup(createElement(MatchSnippets, { match: m["a"] }));
    expect(text(html)).toContain("Notes:");
    expect(html).toContain("<mark");
    expect(html).toMatch(/<mark[^>]*>microphone<\/mark>/);
  });
  it("adds nothing when the match is already visible on the row", () => {
    const byName = searchCues(cues, "mic check", new Map())["c"];
    expect(renderToStaticMarkup(createElement(MatchSnippets, { match: byName }))).toBe("");
    expect(renderToStaticMarkup(createElement(MatchSnippets, { match: undefined }))).toBe("");
  });
  it("an empty query is not a search", () => {
    expect(searchTerms("  ")).toEqual([]);
  });
});

describe("bulk preview markup", () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ id: `r${n}`, name: `Cue ${n}`, sort_order: n, status: n === 10 ? "cut" : "confirmed", color_tag: null, partition_id: null }));
  const preview = buildBulkPreview({
    op: { kind: "status", value: "cut" }, selectedIds: new Set(rows.map((r) => r.id)), rows, visibleIds: new Set(["r1"]), liveIds: new Set(["r2"]),
    sectionLabel: () => "No section", colorLabel: (t) => t ?? "None",
  });
  const html = renderToStaticMarkup(createElement(BulkPreviewView, { preview }));
  it("shows the count, before and after per cue, what is left alone, hidden and live cues, and the honest apply note", () => {
    const out = text(html);
    expect(out).toContain("Status will be set to “cut” on 9 cues.");
    expect(out).toContain("1 selected cue already has it and will be left alone.");
    expect(out).toContain("#1 |Cue 1: |confirmed| → |cut");
    expect(out).toContain("and 1 more"); // 9 changes, 8 listed
    expect(out).toContain("This changes the cue that is on air now: “Cue 2”.");
    expect(out).toContain("Hidden but included:");
    expect(out).toContain("If the answer is lost");
    expect(out).not.toMatch(/atomic|all or nothing|rolled back/i);
  });
});

describe("Plan page wiring (source audit)", () => {
  const src = readFileSync(path.resolve(__dirname, "../../app/e/[eventId]/operator/cue-sheet/page.tsx"), "utf8");
  it("section disclosure is a real button with expanded/controls state and a stable id", () => {
    expect(src).toMatch(/aria-expanded=\{!view\.collapsed\}/);
    expect(src).toMatch(/aria-controls=\{bodyId\}/);
    expect(src).toMatch(/const key = sectionKey\(group\.partitionId\)/);
  });
  it("collapsing never filters the data: rows, totals and schedule checks keep using the full list", () => {
    expect(src).toMatch(/if \(view\.collapsed && !isLiveRow\(row\)\) return null;/); // render-time skip only
    expect(src).not.toMatch(/setRows\([^)]*collapsed/);
    const checks = src.slice(src.indexOf("deriveScheduleChecksView<ProgramRow>({"), src.indexOf("deriveScheduleChecksView<ProgramRow>({") + 400);
    expect(checks).toMatch(/\brows,/); // schedule checks still take the full `rows`
    expect(checks).not.toMatch(/filteredRows|collapsed/);
  });
  it("search ignores collapse (flat list) and Escape clears it", () => {
    expect(src).toMatch(/\{search\.trim\(\) &&\s*filteredRows\?\.map/);
    expect(src).toMatch(/e\.key === "Escape" && search !== ""/);
  });
  it("Show cue expands a collapsed section before revealing, and bulk apply sends only the previewed ids", () => {
    expect(src).toMatch(/updateCollapsed\(without\(collapsedRef\.current, key\)\)/);
    expect(src).toMatch(/function handleBulkApply\(\{ op, ids \}: BulkApply\)/);
    expect(src).not.toMatch(/ids: Array\.from\(selected\)/);
  });
  it("bulk apply goes through the recovery controller and the page never resends or trusts stale rows", () => {
    const fn = src.slice(src.indexOf("function handleBulkApply"), src.indexOf("async function handleDeleteSessionConfirmed"));
    expect(fn).toMatch(/bulk\.run\(activeSessionId, body, ids/);
    expect(fn).not.toMatch(/fetch\(/); // the PATCH lives in the controller, with a deadline
    expect(src).toMatch(/bulk\.sessionChanged\(next\)/);
    expect(src).toMatch(/Promise<ReloadOutcome>/); // the shared refresh now reports its outcome
  });
});
