import { describe, expect, it } from "vitest";
import { describeOutputBasis, freshnessOf, OUTPUT_BEHAVIOR, type OutputBasis } from "./output-status";

describe("describeOutputBasis (KF-240)", () => {
  const b = (o: Partial<OutputBasis>): OutputBasis => ({ plan: { status: "current-issue", version: 3 }, run: { state: "running", basis: "issue", version: 3 }, ...o });
  it("says which issued version the plan and the run follow", () => {
    expect(describeOutputBasis(b({}))).toEqual({ text: "Plan: issued version 3 · Run follows issued version 3", tone: "ok" });
  });
  it("a draft, a run on a draft, a run behind the issue, and nothing known are each said and never 'ok'", () => {
    expect(describeOutputBasis(b({ plan: { status: "draft-ahead", version: 3 } }))).toMatchObject({ text: expect.stringContaining("draft, edited since issued version 3"), tone: "attention" });
    expect(describeOutputBasis(b({ run: { state: "running", basis: "draft", version: null } }))).toMatchObject({ text: expect.stringContaining("Run follows an unissued draft"), tone: "attention" });
    expect(describeOutputBasis(b({ plan: { status: "current-issue", version: 4 } }))).toMatchObject({ tone: "attention" });
    expect(describeOutputBasis(null)).toEqual({ text: "Plan version unknown", tone: "unknown" });
    expect(describeOutputBasis(b({ plan: { status: "unknown", version: null }, run: { state: "unknown" } }))).toMatchObject({ tone: "unknown" });
    expect(describeOutputBasis(b({ plan: { status: "never-issued", version: null }, run: { state: "none" } })).text).toBe("Plan: draft, never issued · No run recorded");
  });
});

describe("freshnessOf", () => {
  it("fresh, stale, reconnecting and disconnected are distinct and quantified; it never says live without an update", () => {
    const now = 1_000_000;
    expect(freshnessOf("connected", now - 3000, now)).toEqual({ state: "fresh", text: "Updated 3 s ago." });
    expect(freshnessOf("connected", now - 45_000, now)).toEqual({ state: "stale", text: "Stale: last update 45 s ago." });
    expect(freshnessOf("reconnecting", now - 70_000, now).text).toBe("Reconnecting. Showing what was received 1 min ago.");
    expect(freshnessOf("disconnected", now - 3 * 3600_000, now).text).toBe("Disconnected. Showing what was received 3 h ago.");
    expect(freshnessOf("connected", null, now).state).toBe("unknown");
    expect(freshnessOf("disconnected", null, now).text).toBe("Disconnected. Nothing has been received.");
  });
});

describe("what an output does on failure is stated for every event, and outputs never issue commands (KF-242)", () => {
  it("covers each event with what it shows and what a person does", () => {
    for (const [event, behavior] of Object.entries(OUTPUT_BEHAVIOR)) {
      expect(behavior.shows.length, event).toBeGreaterThan(20);
      expect(behavior.person.length, event).toBeGreaterThan(10);
      expect(behavior.issuesCommands).toBe(false);
    }
    expect(OUTPUT_BEHAVIOR["access-revoked"].retries).toBe(false);
  });
});
