import { describe, expect, it } from "vitest";
import { matchCue, removeTerm, searchCues, searchTerms, snippetAround, summarizeSearch, type SearchableCue } from "./cue-search";

const cue = (id: string, n: number, over: Partial<SearchableCue> = {}): SearchableCue => ({
  id, sort_order: n, name: `Cue ${id}`, presenter: null, presenter_requirement: null, description: null, remarks: null, props: null,
  camera_angle: null, hall_lights: null, stage_lights: null, status: "confirmed", partition_id: "p1", ...over,
});
const section = new Map([["p1", "Opening ceremony"], ["p2", "Closing"]]);
const ids = (m: Record<string, unknown>) => Object.keys(m);

describe("cue search", () => {
  const cues = [
    cue("a", 1, { name: "Welcome", presenter: "Dr Rao" }),
    cue("b", 2, { name: "Keynote", remarks: "Bring the red microphone to the lectern before doors open", partition_id: "p2" }),
    cue("c", 3, { name: "Panel", props: "Four stools, one water jug", camera_angle: "Wide" }),
    cue("d", 12, { name: "Closing remarks", status: "cut" }),
  ];

  it("keeps matching names and presenters as before", () => {
    expect(ids(searchCues(cues, "welcome", section))).toEqual(["a"]);
    expect(ids(searchCues(cues, "rao", section))).toEqual(["a"]);
  });
  it("finds content that used to be invisible to search: notes, props, camera, section, status", () => {
    expect(ids(searchCues(cues, "microphone", section))).toEqual(["b"]);
    expect(ids(searchCues(cues, "stools", section))).toEqual(["c"]);
    expect(ids(searchCues(cues, "wide", section))).toEqual(["c"]);
    expect(ids(searchCues(cues, "ceremony", section))).toEqual(["a", "c", "d"].filter((x) => section.get(cues.find((c) => c.id === x)!.partition_id!) === "Opening ceremony"));
    expect(ids(searchCues(cues, "cut", section))).toEqual(["d"]);
  });
  it("requires every term, across different fields", () => {
    expect(ids(searchCues(cues, "keynote microphone", section))).toEqual(["b"]);
    expect(ids(searchCues(cues, "welcome microphone", section))).toEqual([]);
  });
  it("matches cue numbers: #12 is the number only, a bare number also matches text", () => {
    expect(ids(searchCues(cues, "#12", section))).toEqual(["d"]);
    expect(ids(searchCues([...cues, cue("e", 5, { name: "Room 12 reset" })], "#12", section))).toEqual(["d"]);
    expect(ids(searchCues([...cues, cue("e", 5, { name: "Room 12 reset" })], "12", section)).sort()).toEqual(["d", "e"]);
  });
  it("returns a snippet naming the field, and marks fields already visible on the row", () => {
    const m = matchCue(cues[1], searchTerms("microphone"), section)!;
    expect(m.fields).toHaveLength(1);
    expect(m.fields[0]).toMatchObject({ label: "Notes", onRow: false });
    expect(m.fields[0].snippet.match.toLowerCase()).toBe("microphone");
    expect(m.fields[0].snippet.before.startsWith("…")).toBe(false); // starts near the beginning
    const byName = matchCue(cues[0], searchTerms("welcome"), section)!;
    expect(byName.fields[0]).toMatchObject({ label: "Name", onRow: true });
  });
  it("never searches or reveals presenter contact details", () => {
    const withContact = { ...cue("z", 9), presenter_contact: "secret@example.com" } as SearchableCue;
    expect(ids(searchCues([withContact], "secret", section))).toEqual([]);
    expect(ids(searchCues([withContact], "example.com", section))).toEqual([]);
  });
  it("is case-insensitive and ignores empty or whitespace-only queries", () => {
    expect(ids(searchCues(cues, "WELCOME", section))).toEqual(["a"]);
    expect(Object.keys(searchCues(cues, "   ", section))).toHaveLength(0);
    expect(searchTerms("  a  A b ")).toEqual(["a", "b"]);
  });
  it("snippets trim long text around the match with ellipses", () => {
    const long = `${"x ".repeat(60)}NEEDLE${" y".repeat(60)}`;
    const s = snippetAround(long, "needle")!;
    expect(s.match).toBe("NEEDLE");
    expect(s.before.startsWith("…") && s.after.endsWith("…")).toBe(true);
    expect(s.before.length + s.after.length).toBeLessThan(100);
    expect(snippetAround("short", "zzz")).toBeNull();
  });
  it("removes one term from the query without touching the others", () => {
    expect(removeTerm("keynote Microphone", "microphone")).toBe("keynote");
    expect(removeTerm("keynote", "keynote")).toBe("");
  });
  it("summarises what is hidden, so an empty list never looks like missing data", () => {
    expect(summarizeSearch("", 5, 5)).toMatchObject({ active: false, hidden: 0, text: "" });
    expect(summarizeSearch("kb", 3, 40)).toMatchObject({ active: true, hidden: 37, matchLogic: "Cues matching this", text: "Showing 3 of 40 cues; 37 are hidden by this search." });
    expect(summarizeSearch("kb mic", 0, 40).text).toBe("No cues match. 40 cues are hidden by this search.");
    expect(summarizeSearch("a b", 1, 1).matchLogic).toBe("Cues must match all of these");
  });
});
