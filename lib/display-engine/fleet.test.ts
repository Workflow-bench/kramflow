import { describe, expect, it } from "vitest";
import { fleetRows, fleetSummary, isUnnamed, type FleetDisplay } from "./fleet";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const d = (o: Partial<FleetDisplay> = {}): FleetDisplay => ({ id: "abc123def", name: "Lobby left", type: "general", room: "Lobby", profileId: null, lastSeenAt: new Date(NOW - 5000).toISOString(), appVersion: "v2", ...o });
const kinds = (x: FleetDisplay, target: string | null = "v2") => fleetRows([x], NOW, target)[0].attention.map((a) => a.kind);

describe("fleet attention (KF-243, 244, 249)", () => {
  it("a healthy, named, current display needs nothing", () => {
    expect(kinds(d())).toEqual([]);
  });
  it("unnamed (its own id or a bare default) is flagged; a readable name is not", () => {
    expect(isUnnamed({ id: "abc123def", name: "abc123def" })).toBe(true);
    expect(isUnnamed({ id: "x", name: "Display a1b2c3d4" })).toBe(true);
    expect(isUnnamed({ id: "x", name: "Green room door" })).toBe(false);
    expect(kinds(d({ name: "abc123def" }))).toContain("unnamed");
  });
  it("late heartbeat is stale; long silence is offline; never heard from is said", () => {
    expect(kinds(d({ lastSeenAt: new Date(NOW - 45_000).toISOString() }))).toEqual(["stale"]);
    expect(kinds(d({ lastSeenAt: new Date(NOW - 5 * 60_000).toISOString() }))).toEqual(["offline"]);
    expect(fleetRows([d({ lastSeenAt: "garbage" })], NOW, "v2")[0].attention[0].text).toBe("Never heard from.");
  });
  it("a different version is flagged only when both are known and the target is a real build", () => {
    expect(kinds(d({ appVersion: "v1" }))).toEqual(["old-version"]);
    expect(kinds(d({ appVersion: "v1" }), "dev")).toEqual([]);
    expect(kinds(d({ appVersion: null }))).toEqual([]);
  });
  it("a custom display without a profile is flagged", () => {
    expect(kinds(d({ type: "custom" }))).toEqual(["no-profile"]);
    expect(kinds(d({ type: "custom", profileId: "p1" }))).toEqual([]);
  });
  it("retire: pending while offline says it has NOT confirmed; only the screen's own confirmation reads retired", () => {
    const pending = fleetRows([d({ pendingCommand: { type: "retire", issuedAt: "x" }, lastSeenAt: new Date(NOW - 10 * 60_000).toISOString() })], NOW, "v2")[0].attention;
    expect(pending.map((a) => a.kind)).toContain("retire-pending");
    expect(pending.find((a) => a.kind === "retire-pending")?.text).toContain("NOT confirmed");
    const done = fleetRows([d({ retiredAt: "2026-11-01T11:00:00Z", lastSeenAt: new Date(NOW - 3_600_000).toISOString() })], NOW, "v2")[0].attention;
    expect(done.map((a) => a.kind)).toEqual(["retired"]);
  });
  it("the summary counts what needs attention and says when versions are not reported", () => {
    const rows = fleetRows([d(), d({ id: "b", lastSeenAt: new Date(NOW - 9 * 60_000).toISOString() })], NOW, "v2");
    expect(fleetSummary(rows, true)).toBe("1 of 2 displays needs attention.");
    expect(fleetSummary([], false)).toContain("Versions aren't reported");
  });
});
