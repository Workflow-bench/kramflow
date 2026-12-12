import { describe, expect, it } from "vitest";
import { followLabel, initialFollow, stepFollow } from "./follow";

describe("stepFollow", () => {
  it("starts off and does not scroll when the live cue moves", () => {
    expect(stepFollow(initialFollow, "liveMoved").scroll).toBe(false);
  });
  it("turning follow on jumps to live; turning it off does not", () => {
    const on = stepFollow(initialFollow, "toggle");
    expect(on).toEqual({ state: { auto: true, paused: false }, scroll: true });
    expect(stepFollow(on.state, "toggle")).toEqual({ state: { auto: false, paused: false }, scroll: false });
  });
  it("follows live moves while on", () => {
    expect(stepFollow({ auto: true, paused: false }, "liveMoved").scroll).toBe(true);
  });
  it("scrolling away pauses follow and the live cue stops pulling the view", () => {
    const p = stepFollow({ auto: true, paused: false }, "userScrolled").state;
    expect(p.paused).toBe(true);
    expect(stepFollow(p, "liveMoved").scroll).toBe(false);
  });
  it("scrolling with follow off changes nothing", () => {
    expect(stepFollow(initialFollow, "userScrolled").state).toEqual(initialFollow);
  });
  it("return to live scrolls once and resumes a paused follow", () => {
    const r = stepFollow({ auto: true, paused: true }, "returnToLive");
    expect(r).toEqual({ state: { auto: true, paused: false }, scroll: true });
    expect(stepFollow(initialFollow, "returnToLive").scroll).toBe(true);
  });
  it("labels each state in words", () => {
    expect(followLabel(initialFollow)).toMatch(/off/);
    expect(followLabel({ auto: true, paused: true })).toMatch(/paused/);
  });
});
