import { describe, expect, it } from "vitest";
import { ASSIST_COPY, BOUNDARIES, REHEARSAL_STEPS, ROLE_INTROS } from "@/lib/onboarding/content";
import { missingRequired, parseHeaderRow, sampleCsv, SAMPLE_HEADERS, suggestMapping } from "@/lib/onboarding/mapping-help";
import { runScenario } from "@/lib/onboarding/demo";
import * as XLSX from "xlsx";
import { parseCueSheet } from "@/lib/parse-cuesheet";

describe("capability boundaries (KF-008)", () => {
  it("each boundary names what backs it, and nothing claims a provider delivery, a backup, a scale or a human service that is not proven", () => {
    for (const b of BOUNDARIES) { expect(b.backing.length).toBeGreaterThan(3); expect(b.says.length).toBeGreaterThan(40); }
    const all = BOUNDARIES.map((b) => b.says).join(" ");
    expect(all).toMatch(/NOT been tested|NOT been drilled/);
    expect(all).toMatch(/never queued/);
    expect(all).not.toMatch(/guarantee|always available|99\.|unlimited|automatic backup|we will call/i);
  });
});
describe("mapping assistance (KF-007)", () => {
  it("suggests fields from header text with a stated confidence and reason, never silently guesses, and flags a missing cue-name column", () => {
    const s = suggestMapping(parseHeaderRow("Cue No\tStart\tLength\tTitle\tSpeaker\tPhone\tVibes\tAnother Title"));
    const by = Object.fromEntries(s.map((x) => [x.header, x]));
    expect(by["Cue No"]).toMatchObject({ target: "#", confidence: "likely" });
    expect(by.Start).toMatchObject({ target: "Start Time" });
    expect(by.Length).toMatchObject({ target: "Duration (Min)" });
    expect(by.Title).toMatchObject({ target: "Item" });
    expect(by.Speaker).toMatchObject({ target: "Presenter" });
    expect(by.Phone).toMatchObject({ target: "Presenter Contact" });
    expect(by.Vibes).toMatchObject({ target: null, confidence: "none" });
    expect(by["Another Title"]).toMatchObject({ target: null, why: expect.stringContaining("already looks like") });
    expect(suggestMapping(["Start", "Length"]).length).toBe(2);
    expect(missingRequired(suggestMapping(["Start", "Length"]))[0]).toContain("Item");
    expect(suggestMapping(["Item"])[0].confidence).toBe("exact");
  });
  it("the synthetic sample is a real template the real parser reads, with no real contacts", () => {
    const aoa = [["Sample Event | Day 1 | Morning"], [], SAMPLE_HEADERS, [1, 0.375, 0.3785, 5 / 1440, "WELCOME", "Welcome", "Sample Host", "", "000-000-0000 (sample)", ""]];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Sheet1");
    expect(parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))).programs).toHaveLength(1);
    expect(sampleCsv()).toContain("(sample)");
    expect(sampleCsv()).not.toMatch(/@|\+1/);
  });
});
describe("runnable example (KF-006) and role onboarding (KF-354)", () => {
  it("each scenario says what changes, who resolves it and what the example cannot show; a cue change moves only computed starts", () => {
    for (const s of ["missing-presenter", "late-asset", "cue-change"] as const) { const o = runScenario(s); expect(o.whoResolves.length).toBeGreaterThan(20); expect(o.limits).toContain("sample plan"); expect(o.effects.length).toBeGreaterThan(1); }
    const c = runScenario("cue-change");
    expect(c.effects.join(" ")).toContain("moves from 09:25 to 09:30");
    expect(c.effects.join(" ")).toContain("fixed start");
    expect(runScenario("late-asset").headline).toContain("Sponsor video");
  });
  it("there is a short introduction per role, each step points at a real destination, and rehearsal steps are there", () => {
    expect(Object.keys(ROLE_INTROS).sort()).toEqual(["admin", "caller", "crew"]);
    const dests = new Set(["brief", "readiness", "operator", "me", "lens", "records", "operator/cue-sheet", "settings", "rehearsal", "reports"]);
    for (const r of Object.values(ROLE_INTROS)) { expect(r.steps.length).toBeLessThanOrEqual(4); for (const s of r.steps) expect(dests.has(s.where), s.where).toBe(true); }
    expect(REHEARSAL_STEPS.length).toBe(5);
    expect(ASSIST_COPY).toContain("[name]");
  });
});
