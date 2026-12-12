import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ScheduleChecksPanel,
  ScheduleChecksSummary,
  summaryText,
  type ScheduleChecksDisclosure,
} from "../components/cue-sheet/schedule-checks";
import { analyzeSchedule, type CheckCue } from "./schedule-checks";

// KF-004: the real components rendered by React (server markup) for each
// status, plus a source audit of how the Plan page wires them. The browser
// run covers interaction; this pins the markup and the wiring in CI.

const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const cue = (id: string, order: number, s: string, e: string, d: number, over: Partial<CheckCue> = {}): CheckCue => ({
  id, name: id.toUpperCase(), order, type: "item", partitionId: "p", timeIsComputed: false, start: s, end: e, durationMinutes: d, auditoriumId: null, ...over,
});
const P = [{ id: "p", label: "Morning", startTime: "9:00 AM" }];
const withIssues = analyzeSchedule({
  cues: [cue("a", 1, "10:00 AM", "10:30 AM", 30), cue("b", 2, "10:25 AM", "10:45 AM", 20), cue("c", 3, "10:55 AM", "11:10 AM", 15)],
  partitions: P,
});
const clean = analyzeSchedule({ cues: [cue("a", 1, "10:00 AM", "10:30 AM", 30)], partitions: P });
const disclosure = (open: boolean, feedback: string | null = null): ScheduleChecksDisclosure => ({
  open,
  setOpen: vi.fn(),
  feedback,
  setFeedback: vi.fn(),
  panelId: "panel-1",
  toggleRef: { current: null },
});
const common = { cueName: (id: string) => id.toUpperCase(), sectionLabel: () => "Morning", onShowCue: vi.fn() as never };

describe("summary markup", () => {
  it("is a button with an expanded state, and the text carries meaning without colour", () => {
    const html = renderToStaticMarkup(createElement(ScheduleChecksSummary, { status: "ready", result: withIssues, disclosure: disclosure(false) }));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Schedule checks · 1 to review · 1 note");
    expect(html).not.toContain("aria-controls"); // only while the panel exists
    const open = renderToStaticMarkup(createElement(ScheduleChecksSummary, { status: "ready", result: withIssues, disclosure: disclosure(true) }));
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-controls="panel-1"');
  });

  it("states never read as a clean result unless the check actually ran", () => {
    expect(summaryText("checking", null)).toBe("Schedule checks: checking…");
    expect(summaryText("inputs-changed", null)).toBe("Schedule checks: updating…");
    expect(summaryText("error", null)).toBe("Schedule checks unavailable");
    expect(summaryText("ready", clean)).toBe("No timing issues found in checked sections");
    expect(summaryText("ready", clean)).not.toMatch(/ready to run/i);
    const withUnchecked = { ...clean, uncheckedCueIds: ["x"] };
    expect(summaryText("ready", withUnchecked)).toBe("No timing issues found in checked sections · 1 not checked");
  });

  it("a refresh failure on last-good rows is said out loud in the summary", () => {
    expect(summaryText("ready", clean, true)).toBe("No timing issues found in checked sections · couldn't refresh");
    expect(summaryText("error", null, true)).toBe("Schedule checks unavailable");
  });

  it("is busy (not clean) while checking", () => {
    const html = renderToStaticMarkup(createElement(ScheduleChecksSummary, { status: "checking", result: null, disclosure: disclosure(false) }));
    expect(html).toContain('aria-busy="true"');
  });
});

describe("panel markup", () => {
  it("closed renders nothing", () => {
    expect(renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "ready", result: withIssues, disclosure: disclosure(false), ...common }))).toBe("");
  });

  it("lists the overlap and the gap with quantities, hints and one Show cue per affected cue", () => {
    const html = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "ready", result: withIssues, disclosure: disclosure(true), ...common }));
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Schedule checks"');
    expect(html).toContain("B overlaps A by 5 min.");
    expect(html).toContain("10 min gap before C.");
    expect(html).toContain("Review the fixed start or the preceding duration.");
    expect(html).toContain("Confirm this is intentional.");
    expect(html).toContain('aria-label="Show cue: A"');
    expect(html).toContain('aria-label="Show cue: B"');
    expect(html).toContain("2 findings involving 3 cues.");
    expect(html).toMatch(/Review:/);
    expect(html).toMatch(/Note:/);
    expect(html).toContain("doesn&#x27;t mean the show is ready");
  });

  it("non-ready statuses explain themselves and show no findings", () => {
    for (const status of ["checking", "inputs-changed", "error"] as const) {
      const html = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status, result: null, disclosure: disclosure(true), ...common }));
      expect(html).not.toContain("Show cue");
      expect(html).not.toContain("No timing issues");
    }
    const err = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "error", result: null, disclosure: disclosure(true), ...common }));
    expect(err).toContain("isn&#x27;t a finding about the schedule");
  });

  it("failure states offer a read-only retry; a refresh failure keeps the last result and says it may be stale", () => {
    const err = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "error", result: null, disclosure: disclosure(true), onRetry: vi.fn(), ...common }));
    expect(err).toContain("Try loading the cues again");
    expect(err).toContain("isn&#x27;t a finding about the schedule");
    const stale = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "ready", result: withIssues, refreshFailed: true, disclosure: disclosure(true), onRetry: vi.fn(), ...common }));
    expect(stale).toContain("latest refresh failed");
    expect(stale).toContain("Try loading the cues again");
    expect(stale).toContain("B overlaps A by 5 min.");
    const plain = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "ready", result: withIssues, disclosure: disclosure(true), onRetry: vi.fn(), ...common }));
    expect(plain).not.toContain("Try loading the cues again");
  });

  it("local feedback is a polite status region, separate from anything that updates on a clock tick", () => {
    const html = renderToStaticMarkup(createElement(ScheduleChecksPanel, { status: "ready", result: withIssues, disclosure: disclosure(true, "Search cleared so the cue can be shown."), ...common }));
    expect(html).toContain('role="status"');
    expect(html).toContain("Search cleared so the cue can be shown.");
  });
});

describe("page wiring (source audit)", () => {
  const page = read("app/e/[eventId]/operator/cue-sheet/page.tsx");
  it("analyzes the full rows of the viewed session, never the filtered list or the live session", () => {
    const block = page.slice(page.indexOf("const scheduleChecks = useMemo"), page.indexOf("function showScheduleCue"));
    expect(block).toContain("deriveScheduleChecksView<ProgramRow>");
    expect(block).toContain("viewedSessionId: activeSessionId");
    expect(block).toMatch(/rows,\n\s+rowsSessionId,/);
    expect(block).not.toMatch(/filteredRows|searchQuery|state\.activeSessionId/);
  });
  it("a failed first load reaches the UI without rows: summary and panel gates don't require rows", () => {
    const gate = page.slice(page.indexOf("<ScheduleChecksSummary"), page.indexOf("<ScheduleChecksSummary") + 120);
    expect(page).toMatch(/\(rows && rows\.length > 0\) \|\| scheduleChecks\.status === "error"/);
    expect(gate).not.toBe("");
    // The inherited "No session selected" prompt is only for a null list with NO failed load.
    expect(page).toMatch(/rows === null && scheduleChecks\.status !== "error"/);
    expect(page).toContain("Couldn't load this session's cues");
    // Response reading goes through the tested interpreter; failures never become an empty list.
    expect(page).toContain("interpretProgramsResponse<ProgramRow>(res.ok, data)");
    expect(page).not.toMatch(/setRows\(data\.programs \?\? \[\]\)/);
  });
  it("Show cue is read-only: it only searches the DOM, scrolls and focuses", () => {
    const fn = page.slice(page.indexOf("function showScheduleCue"), page.indexOf("// Planning intelligence"));
    expect(fn).not.toMatch(/fetch\(|selectSession|claimControl|setPanel|setRows|router\./);
    expect(fn).toContain("scrollIntoView");
  });
  it("the new modules have no network, live-store, clock or date access", () => {
    for (const f of ["lib/schedule-checks.ts", "lib/schedule-checks-view.ts", "components/cue-sheet/schedule-checks.tsx"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/fetch\(|Date\.now|new Date\(|useEventStore|supabase|useLiveClock|setInterval|setTimeout/);
    }
  });
  it("the shared scheduler and parser are untouched in behaviour (source unchanged markers)", () => {
    const sched = read("lib/schedule.ts");
    expect(sched).toContain("const TIME_RE = /^(\\d{1,2}):(\\d{2})\\s*(AM|PM)$/i;");
    expect(sched).not.toMatch(/schedule-checks/);
  });
});
