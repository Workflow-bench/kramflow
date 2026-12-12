import { describe, expect, it } from "vitest";
import { buildStartPreflight, type PreflightInput } from "./preflight";

const base: PreflightInput = {
  session: { dayLabel: "Day 1", sessionLabel: "Morning", cueCount: 7 },
  control: "held",
  clockHealth: "synced",
  plan: { status: "matches", latestVersion: 3 },
  outputs: { total: 4, online: 4 },
  problems: [],
  schedule: { review: 0, info: 0, unchecked: 0 },
};
const by = (i: PreflightInput) => Object.fromEntries(buildStartPreflight(i).lines.map((l) => [l.id, l]));

describe("start preflight (inventory KF-139)", () => {
  it("everything fine: seven plain lines, nothing needing attention", () => {
    const r = buildStartPreflight(base);
    expect(r.lines.map((l) => l.id)).toEqual(["session", "plan", "control", "clock", "outputs", "checks", "schedule"]);
    expect(r.attention).toBe(0);
    expect(r.unknown).toBe(0);
    expect(by(base).session.detail).toBe("Day 1 · Morning, 7 cues.");
  });

  it("names the event when known", () => {
    expect(by({ ...base, session: { ...base.session, eventName: "Northwind Summit" } }).session.detail).toBe("Northwind Summit · Day 1 · Morning, 7 cues.");
  });

  it("names the session and flags an empty one", () => {
    expect(by({ ...base, session: { ...base.session, cueCount: 1 } }).session.detail).toContain("1 cue.");
    expect(by({ ...base, session: { ...base.session, cueCount: 0 } }).session.tone).toBe("attention");
  });

  it("plan: matches, edited since, never issued, unknown, loading", () => {
    expect(by(base).plan).toMatchObject({ tone: "ok", detail: "Matches issued version 3." });
    expect(by({ ...base, plan: { status: "changed", latestVersion: 3 } }).plan).toMatchObject({ tone: "attention", detail: "Has edits not in issued version 3. It is a draft." });
    expect(by({ ...base, plan: { status: "none", latestVersion: null } }).plan).toMatchObject({ tone: "attention", detail: "No version has been issued. It is a draft." });
    expect(by({ ...base, plan: { status: "unknown", latestVersion: null } }).plan.tone).toBe("unknown");
    expect(by({ ...base, plan: null }).plan.tone).toBe("unknown");
  });

  it("control: held, someone else, nobody", () => {
    expect(by(base).control.tone).toBe("ok");
    expect(by({ ...base, control: "other" }).control).toMatchObject({ tone: "attention", detail: expect.stringContaining("Another operator") });
    expect(by({ ...base, control: "none" }).control.detail).toContain("Take control");
  });

  it("clock: each health state has its own honest sentence", () => {
    expect(by({ ...base, clockHealth: null }).clock.tone).toBe("unknown");
    expect(by({ ...base, clockHealth: "unsynchronized" }).clock.detail).toContain("device's own clock");
    expect(by({ ...base, clockHealth: "stale" }).clock.detail).toContain("old");
    expect(by({ ...base, clockHealth: "uncertain" }).clock.detail).toContain("slept");
    for (const h of ["unsynchronized", "stale", "uncertain"] as const) expect(by({ ...base, clockHealth: h }).clock.tone).toBe("attention");
  });

  it("outputs: none registered, some offline, all online", () => {
    expect(by({ ...base, outputs: { total: 0, online: 0 } }).outputs.tone).toBe("attention");
    expect(by({ ...base, outputs: { total: 3, online: 1 } }).outputs.detail).toBe("1 of 3 displays online.");
    expect(by({ ...base, outputs: { total: 1, online: 1 } }).outputs.detail).toBe("1 display, all online.");
  });

  it("plan problems and schedule findings are listed, and counted as attention only when they need review", () => {
    const i = { ...base, problems: ["2 cues missing a duration"], schedule: { review: 2, info: 1, unchecked: 1 } };
    expect(by(i).checks).toMatchObject({ tone: "attention", detail: "2 cues missing a duration." });
    expect(by(i).schedule).toMatchObject({ tone: "attention", detail: "2 to review, 1 note, 1 cue not checked." });
    expect(buildStartPreflight(i).attention).toBe(2);
    // notes alone are not a problem, but are not "all clear" either
    expect(by({ ...base, schedule: { review: 0, info: 2, unchecked: 0 } }).schedule).toMatchObject({ tone: "unknown", detail: "2 notes." });
    expect(by({ ...base, schedule: null }).schedule).toMatchObject({ tone: "unknown", detail: "Unavailable." });
  });

  it("never says the show is ready", () => {
    const all = buildStartPreflight(base).lines.map((l) => l.detail).join(" ");
    expect(all).not.toMatch(/ready to (go|run|live)/i);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
describe("wiring (source audit)", () => {
  const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");
  it("the preflight lives inside the Start confirmation; ONLY the known blockers (no control, no cues, an unresolved command) disable Start", () => {
    const panel = read("components/operator/controls-panel.tsx");
    const start = panel.slice(panel.indexOf('title="Start the session?"'), panel.indexOf('title="Finish the session?"'));
    expect(start).toContain("<StartPreflight");
    expect(start).toContain("control={iHaveControl ?");
    expect(start).toContain("confirmDisabled={startBlockers.length > 0}");
    expect(start).not.toMatch(/\bdisabled=/); // nothing else gates it
  });
  it("the preflight reads only (two GETs: the plan basis and the run) and never writes or claims control", () => {
    const src = read("components/operator/start-preflight.tsx");
    expect(src).not.toMatch(/method:\s*["'](POST|PATCH|PUT|DELETE)/);
    expect(src).not.toMatch(/claimControl|renewControl|start\(/);
    expect(src.match(/fetch\(/g)).toHaveLength(2);
  });
  it("the pre-show readiness badge no longer claims the show is ready", () => {
    expect(read("components/operator/session-readiness.tsx")).not.toMatch(/Ready to go live/);
    expect(read("components/operator/session-readiness.tsx")).toContain("No automatic problems found");
  });
});

import { buildStartPreflight as build, startBlockers } from "./preflight";
describe("run and blockers (KF-139)", () => {
  const input = { session: { dayLabel: "D", sessionLabel: "S", cueCount: 3 }, control: "held" as const, clockHealth: "synced" as const, plan: { status: "matches" as const, latestVersion: 2 }, outputs: { total: 0, online: 0 }, problems: [], schedule: null };
  it("names the run a start will create or join, and says plainly when run recording is not installed", () => {
    expect(build({ ...input, run: { enabled: true, running: false } }).lines.find((l) => l.id === "run")).toMatchObject({ tone: "ok" });
    expect(build({ ...input, run: { enabled: true, running: true } }).lines.find((l) => l.id === "run")!.detail).toMatch(/does not create a second/);
    expect(build({ ...input, run: { enabled: false, running: false } }).lines.find((l) => l.id === "run")).toMatchObject({ tone: "attention", detail: expect.stringMatching(/not installed/) });
    expect(build({ ...input, run: null }).lines.find((l) => l.id === "run")).toMatchObject({ tone: "unknown" });
  });
  it("blocks only on what the server would refuse or what risks a double command", () => {
    expect(startBlockers({ ...input })).toEqual([]);
    expect(startBlockers({ ...input, control: "other" })[0]).toMatch(/Another operator/);
    expect(startBlockers({ ...input, control: "none" })[0]).toMatch(/Nobody holds control/);
    expect(startBlockers({ ...input, session: { ...input.session, cueCount: 0 } })).toEqual(["This session has no cues."]);
    expect(startBlockers({ ...input, unresolvedCommands: 2 })[0]).toMatch(/no confirmed outcome/);
    expect(build({ ...input, unresolvedCommands: 1 }).lines.find((l) => l.id === "commands")).toBeTruthy();
    // a draft plan, a late clock, offline displays are shown, never blockers
    expect(startBlockers({ ...input })).toEqual([]);
  });
});

describe("show needs in the start check (KF-160, KF-163)", () => {
  const input = { session: { dayLabel: "D", sessionLabel: "S", cueCount: 3 }, control: "held" as const, clockHealth: "synced" as const, plan: { status: "matches" as const, latestVersion: 2 }, outputs: { total: 1, online: 1 }, problems: [], schedule: null };
  const needs = (n: Parameters<typeof build>[0]["needs"]) => build({ ...input, needs: n }).lines.find((l) => l.id === "needs");
  it("is absent unless the caller supplies it", () => expect(build(input).lines.find((l) => l.id === "needs")).toBeUndefined());
  it("never says ready: nothing recorded and unreadable are 'unknown', not 'ok'", () => {
    expect(needs(null)).toMatchObject({ tone: "unknown" });
    expect(needs({ status: "none" })).toMatchObject({ tone: "unknown", detail: expect.stringMatching(/hasn't been assessed/) });
    expect(needs({ status: "unavailable" })).toMatchObject({ tone: "unknown", detail: expect.stringMatching(/Nothing is known/) });
  });
  it("names unconfirmed critical needs, counts unknown and out-of-date ones, and shows without blocking the start", () => {
    const line = needs({ status: "known", blocking: 3, unknown: 1, stale: 1, titles: ["Wireless mic", "Opening video", "Camera 2", "Lights"] });
    expect(line).toMatchObject({ tone: "attention" });
    expect(line!.detail).toMatch(/3 critical needs not confirmed \(1 unknown, 1 out of date\): Wireless mic; Opening video; Camera 2…/);
    expect(line!.detail).toMatch(/Starting is still allowed/);
    expect(build({ ...input, needs: { status: "known", blocking: 3, unknown: 0, stale: 0, titles: [] } }).blockers).toEqual([]);
  });
  it("'ok' only says what is recorded", () => expect(needs({ status: "known", blocking: 0, unknown: 0, stale: 0, titles: [] })!.detail).toMatch(/only what was recorded/));
});
