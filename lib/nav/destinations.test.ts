import { describe, expect, it } from "vitest";
import { DEFAULT_PINNED, DESTINATIONS, matchesDestination, destinationById, normalizePinned, resolveDestination } from "./destinations";

const E = "ev-1";
const at = (p: string) => resolveDestination(`/e/${E}${p}`, E);

describe("active destination", () => {
  it.each([
    ["/operator/cue-sheet", "plan"], ["/operator/cue-sheet/issues", "plan"], ["/operator/cue-sheet/report", "plan"],
    ["/operator", "run"], ["/operator/", "run"], ["/readiness", "readiness"], ["/readiness/call-sheet", "readiness"],
    ["/script", "script"], ["/lens", "departments"], ["/brief", "brief"], ["/reports", "reports"], ["/records", "coordinate"],
    ["/me", "mycall"], ["/help", "help"], ["/displays", "displays"], ["/broadcast", "displays"], ["/settings", "settings"], ["/remote", "remote"],
  ])("%s selects %s", (p, id) => expect(at(p)).toBe(id));

  it("Brief, Reports and Help no longer fall through to Run (the old destinationFor bug)", () => {
    for (const p of ["/brief", "/reports", "/help"]) expect(at(p)).not.toBe("run");
  });
  it("unknown paths and other events select nothing — never Run", () => {
    expect(at("/nope")).toBeNull();
    expect(at("/operator/surprise")).toBeNull();
    expect(at("")).toBeNull();
    expect(at("/rehearsal")).toBeNull();
    expect(resolveDestination("/e/other/operator", E)).toBeNull();
    expect(resolveDestination("/dashboard", E)).toBeNull();
    expect(resolveDestination(null, E)).toBeNull();
  });
  it("matches whole segments, not substrings", () => {
    expect(at("/scripture")).toBeNull();
    expect(at("/helpdesk")).toBeNull();
    expect(at("/operator-cue-sheet")).toBeNull();
    expect(resolveDestination(`/x/e/${E}/brief`, E)).toBeNull();
    expect(resolveDestination(`/e/${E}x/brief`, E)).toBeNull();
  });
  it("query and hash never break selection", () => {
    expect(at("/operator/cue-sheet?session=s2#row-4")).toBe("plan");
    expect(at("/brief#top")).toBe("brief");
  });
});

describe("registry", () => {
  it("defaults are exactly Plan, Run, Displays, Settings, in that order", () => {
    expect(DEFAULT_PINNED).toEqual(["plan", "run", "displays", "settings"]);
    expect(DESTINATIONS.filter((d) => DEFAULT_PINNED.includes(d.id)).map((d) => d.id)).toEqual(["plan", "run", "displays", "settings"]);
  });
  it("labels and ids are unique and every path is distinct", () => {
    expect(new Set(DESTINATIONS.map((d) => d.label)).size).toBe(DESTINATIONS.length);
    expect(new Set(DESTINATIONS.map((d) => d.path)).size).toBe(DESTINATIONS.length);
  });
  it("normalizePinned: registry order, no duplicates, no unknowns, Settings always, empty stays empty-plus-Settings", () => {
    expect(normalizePinned(["help", "plan", "plan", "bogus", 7, null, "remote"])).toEqual(["plan", "help", "settings"]);
    expect(normalizePinned([])).toEqual(["settings"]);
  });
  it("palette finds every destination by its canonical name and the legacy names", () => {
    for (const d of DESTINATIONS) expect(matchesDestination(d, d.label)).toBe(true);
    expect(matchesDestination(destinationById("run"), "console")).toBe(true);
    expect(matchesDestination(destinationById("plan"), "cue sheet")).toBe(true);
    expect(matchesDestination(destinationById("brief"), "brief")).toBe(true);
    expect(matchesDestination(destinationById("brief"), "zzz")).toBe(false);
  });
});
