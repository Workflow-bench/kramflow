import { describe, expect, it } from "vitest";
import { ruleFindings } from "@/lib/ai/preflight-rules";
import { verifyBriefFacts } from "@/lib/ai/verify";
import type { ReviewItem } from "@/lib/ai/readiness-review";

// Remaining-local R1: F5 (overlap uses the Schedule check's day-context rules) and L1 (quote offsets index the ORIGINAL text).
const item = (order: number, start_time: string | null, end_time: string | null, o: Partial<ReviewItem> = {}): ReviewItem => ({ order, type: "item", name: `Cue ${order}`, section: null, presenter: "P", has_presenter_contact: true, duration: 10, start_time, end_time, audio_mics: false, audio_track: false, video_sidescreen: "none", video_ppt_needed: false, backdrop: false, remarks: null, presenter_requirement: null, status: "ready", ...o });
const ids = (items: ReviewItem[]) => ruleFindings(items).map((f) => f.id);

describe("F5: overlap findings reuse the schedule check's day context", () => {
  it("a normal midnight rollover is not an overlap", () => {
    expect(ids([item(1, "11:40 PM", "11:50 PM"), item(2, "12:05 AM", "12:15 AM")])).not.toContain("rule:overlap");
    expect(ids([item(1, "11:50 PM", "12:00 AM"), item(2, "12:00 AM", "12:10 AM")])).not.toContain("rule:overlap");
  });
  it("real same-day overlaps are still definite, and name both cues", () => {
    const f = ruleFindings([item(1, "10:00 AM", "10:20 AM"), item(2, "10:10 AM", "10:30 AM")]).find((x) => x.id === "rule:overlap")!;
    expect(f.severity).toBe("warning");
    expect(f.items).toEqual([1, 2]);
    // An overlap that would only exist across midnight is not claimed as definite: the labels carry no day, so it is reported as unsettled.
    const across = ids([item(1, "11:50 PM", "12:10 AM"), item(2, "12:05 AM", "12:20 AM")]);
    expect(across).not.toContain("rule:overlap");
    expect(across).toContain("rule:time-context");
  });
  it("different rooms are never compared; one room unset is only a possible overlap, never a definite one", () => {
    const a = item(1, "10:00 AM", "10:20 AM", { auditorium_id: "hall-a" }), b = item(2, "10:10 AM", "10:30 AM", { auditorium_id: "hall-b" });
    expect(ids([a, b])).not.toContain("rule:overlap");
    expect(ids([a, b])).not.toContain("rule:overlap-possible");
    const c = item(2, "10:10 AM", "10:30 AM", { auditorium_id: null });
    expect(ids([a, c])).toContain("rule:overlap-possible");
    expect(ids([a, c])).not.toContain("rule:overlap");
  });
  it("a section's cues are not compared with another section's", () => {
    expect(ids([item(1, "10:00 AM", "10:20 AM", { partition_id: "p1" }), item(2, "10:10 AM", "10:30 AM", { partition_id: "p2" })])).not.toContain("rule:overlap");
  });
  it("labels that carry no usable day are reported as uncertain, never as an overlap", () => {
    const far = ruleFindings([item(1, "9:00 AM", "9:10 AM"), item(2, "9:30 PM", "9:40 PM")]);
    expect(far.map((f) => f.id)).not.toContain("rule:overlap");
    expect(far.map((f) => f.id)).toContain("rule:time-context");
    expect(far.find((f) => f.id === "rule:time-context")!.severity).toBe("info");
  });
  it("unreadable and missing labels claim nothing definite", () => {
    expect(ids([item(1, "banana", "10:20 AM"), item(2, "10:10 AM", "10:30 AM")])).not.toContain("rule:overlap");
    expect(ids([item(1, "banana", "10:20 AM"), item(2, "10:10 AM", "10:30 AM")])).toContain("rule:time-unreadable");
    expect(ids([item(1, null, null), item(2, null, null)])).not.toContain("rule:overlap");
  });
  it("computed labels and cut cues are handled by the same rules as the Schedule check (a cut cue still takes its place, exactly as the scheduler treats it)", () => {
    expect(ids([item(1, "10:00 AM", "10:20 AM", { time_is_computed: true }), item(2, "10:20 AM", "10:30 AM", { time_is_computed: true })])).not.toContain("rule:overlap");
    expect(ids([item(1, "10:00 AM", "10:20 AM", { status: "cut" }), item(2, "10:10 AM", "10:30 AM")])).toContain("rule:overlap");
  });
});

describe("L1: brief offsets index the original source", () => {
  const verify = (source: string, quote: string, value = quote) => verifyBriefFacts(source, [{ field: "venue", value, quote, confidence: "high" }]).accepted[0];
  it("leading blanks, newlines and runs of spaces do not shift the span", () => {
    const source = "   Event\n\n\nGrand Hall";
    const f = verify(source, "Grand Hall");
    expect(source.slice(f.start, f.end)).toBe("Grand Hall");
    expect(f.quote).toBe("Grand Hall");
  });
  it("case and whitespace differences: the span is the ORIGINAL text that the quote matches", () => {
    const source = "Welcome.\r\n  The   GRAND\n\tHALL  is open.";
    const f = verify(source, "the grand hall is open", "grand hall");
    expect(source.slice(f.start, f.end)).toBe("The   GRAND\n\tHALL  is open");
    expect(f.quote).toBe(source.slice(f.start, f.end));
  });
  it("Unicode: surrogate pairs and expanding lowercase keep the span on whole characters", () => {
    const source = "🎤 Opening — İstanbul Hall 🎤";
    const f = verify(source, "İstanbul Hall", "İstanbul Hall");
    expect(source.slice(f.start, f.end)).toBe("İstanbul Hall");
    const g = verify("é Hall two", "hall two", "Hall");
    expect(g).toBeDefined();
    expect("é Hall two".slice(g.start, g.end)).toBe("Hall two");
  });
  it("a quote that is not in the source is still rejected, and an empty folded quote cannot slip through", () => {
    expect(verifyBriefFacts("Hello there", [{ field: "venue", value: "x", quote: "   ", confidence: "low" } as never]).accepted).toHaveLength(0);
    expect(verifyBriefFacts("Hello there", [{ field: "venue", value: "Mars", quote: "on Mars", confidence: "low" }]).rejected).toHaveLength(1);
  });
});
