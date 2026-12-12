import { describe, expect, it } from "vitest";
import { DEFAULT_UPCOMING_MINUTES, MAX_CLOCK_AGE_MS, upcomingByTime } from "./readiness-upcoming";
import type { Blocker } from "@/lib/domain/requirements";

// KF-166: time-window focus as a display filter. Times are labels in the event's zone; "now" is a server instant.
const blocker = (id: string, cueIds: string[]): Blocker => ({ requirementId: id, title: id, kind: "space", criticality: "critical", state: "needed", cause: "x", cueIds, scope: { level: "cue", id: cueIds[0] ?? null }, owner: null, ageMinutes: 0, evidence: null, nextAction: "" });
const cues = [
  { id: "c1", order: 1, start: "9:00 AM" }, { id: "c2", order: 2, start: "9:10 AM" }, { id: "c3", order: 3, start: "9:20 AM" },
  { id: "c4", order: 4, start: "9:25 AM" }, { id: "c5", order: 5, start: "9:40 AM" }, { id: "c6", order: 6, start: "11:00 AM" }, { id: "cnone", order: 7, start: null },
];
const at = (hhmm: string, tz = "UTC") => Date.parse(`2026-11-01T${hhmm}:00${tz === "UTC" ? "Z" : "+05:30"}`);
const base = { tz: "UTC", windowMinutes: DEFAULT_UPCOMING_MINUTES, clockAgeMs: 5_000, paused: false, driftMinutes: 0 };
const groups = (later: Blocker[], elsewhere: Blocker[] = []) => ({ imminent: [], later, general: [], elsewhere });
const live = (currentOrder: number | null) => ({ showId: "s1", currentOrder, cues });

describe("time window (KF-166)", () => {
  it("includes needs due inside the window, in due order, and not later ones; the default is 10 minutes and only a display filter", () => {
    expect(DEFAULT_UPCOMING_MINUTES).toBe(10);
    // now 9:12: current is c2 (9:10). c4 is due in 13, c3 in 8 but c3 is "near" in real use; here all are `later` so the filter alone decides.
    const u = upcomingByTime(groups([blocker("r3", ["c3"]), blocker("r4", ["c4"]), blocker("r5", ["c5"])]), live(2), { ...base, nowMs: at("09:12") });
    expect(u.soon.map((x) => [x.blocker.requirementId, x.dueInMinutes])).toEqual([["r3", 8]]);
    expect(u.overdue).toEqual([]);
    const wide = upcomingByTime(groups([blocker("r4", ["c4"]), blocker("r5", ["c5"])]), live(2), { ...base, nowMs: at("09:12"), windowMinutes: 30 });
    expect(wide.soon.map((x) => x.blocker.requirementId)).toEqual(["r4", "r5"]);
  });
  it("a cue whose planned start has passed but which the show has not reached is OVERDUE, not silently dropped", () => {
    const u = upcomingByTime(groups([blocker("r3", ["c3"])]), live(2), { ...base, nowMs: at("09:25") });
    expect(u.overdue.map((x) => [x.blocker.requirementId, x.dueInMinutes])).toEqual([["r3", -5]]);
  });
  it("a LATE show shifts what is due later; an EARLY show shifts it earlier", () => {
    const g = groups([blocker("r5", ["c5"])]);
    // c5 planned 9:40. Now 9:25 on the plan clock: 15 away on plan; 10 min late -> 25 away; 10 early -> 5 away.
    expect(upcomingByTime(g, live(4), { ...base, nowMs: at("09:25"), driftMinutes: 0 }).soon).toEqual([]);
    expect(upcomingByTime(g, live(4), { ...base, nowMs: at("09:25"), driftMinutes: 10 }).soon).toEqual([]);
    expect(upcomingByTime(g, live(4), { ...base, nowMs: at("09:25"), driftMinutes: -10 }).soon.map((x) => x.dueInMinutes)).toEqual([5]);
  });
  it("with no actual start recorded it says times are against the plan; on Hold it says they are provisional", () => {
    const g = groups([blocker("r3", ["c3"])]);
    const u = upcomingByTime(g, live(2), { ...base, nowMs: at("09:12"), driftMinutes: null });
    expect(u.againstPlanOnly).toBe(true);
    expect(u.limitation).toMatch(/against the plan clock/);
    const hold = upcomingByTime(g, live(2), { ...base, nowMs: at("09:12"), paused: true });
    expect(hold.limitation).toMatch(/on Hold/);
    expect(hold.soon).toHaveLength(1);
  });
  it("before the show starts it anchors on the first cue (against the plan) and says so", () => {
    const g = groups([blocker("r2", ["c2"])]);
    const u = upcomingByTime(g, live(null), { ...base, nowMs: at("08:55"), driftMinutes: null });
    expect(u.soon).toEqual([]); // 9:10 is 15 minutes away: outside the 10-minute window
    expect(u.limitation).toMatch(/has not started/);
    expect(upcomingByTime(g, live(null), { ...base, nowMs: at("08:55"), driftMinutes: null, windowMinutes: 20 }).soon.map((x) => x.dueInMinutes)).toEqual([15]);
  });
  it("an old or missing clock reading shows NO time window and keeps the order-based list, with the reason", () => {
    const g = groups([blocker("r3", ["c3"])]);
    for (const clockAgeMs of [MAX_CLOCK_AGE_MS + 1, null]) {
      const u = upcomingByTime(g, live(2), { ...base, nowMs: at("09:12"), clockAgeMs });
      expect(u.orderOnly).toBe(true);
      expect(u.soon).toEqual([]);
      expect(u.overdue).toEqual([]);
      expect(u.limitation).toMatch(/clock/);
      expect(u.notPlaced.map((b) => b.requirementId)).toEqual(["r3"]);
    }
  });
  it("cues without a usable start time are not placed; other shows are counted, never placed", () => {
    const u = upcomingByTime(groups([blocker("rn", ["cnone"]), blocker("r3", ["c3"])], [blocker("other", ["x"]), blocker("other2", ["y"])]), live(2), { ...base, nowMs: at("09:12") });
    expect(u.notPlaced.map((b) => b.requirementId)).toEqual(["rn"]);
    expect(u.otherShows).toBe(2);
    expect(u.limitation).toMatch(/other shows are not placed in time/);
    expect(u.limitation).toMatch(/no usable start time/);
  });
  it("a section need is due when its FIRST member cue is", () => {
    const u = upcomingByTime(groups([blocker("sec", ["c5", "c4"])]), live(2), { ...base, nowMs: at("09:15"), windowMinutes: 15 });
    expect(u.soon.map((x) => x.dueInMinutes)).toEqual([10]); // c4 at 9:25
  });
  it("uses the event's zone: the same instant is a different wall time in Asia/Kolkata", () => {
    const g = groups([blocker("r3", ["c3"])]);
    // 03:42 UTC is 09:12 in Kolkata.
    const k = upcomingByTime(g, live(2), { ...base, tz: "Asia/Kolkata", nowMs: Date.parse("2026-11-01T03:42:00Z") });
    expect(k.soon.map((x) => x.dueInMinutes)).toEqual([8]);
    const wrong = upcomingByTime(g, live(2), { ...base, tz: "UTC", nowMs: Date.parse("2026-11-01T03:42:00Z") });
    expect(wrong.soon).toEqual([]);
  });
  it("a show that crosses midnight stays in order: a cue at 12:10 AM after one at 11:50 PM is later, not 23 hours earlier", () => {
    const night = [{ id: "n1", order: 1, start: "11:50 PM" }, { id: "n2", order: 2, start: "12:10 AM" }];
    const u = upcomingByTime(groups([blocker("rn2", ["n2"])]), { showId: "s1", currentOrder: 1, cues: night }, { ...base, nowMs: Date.parse("2026-11-01T23:55:00Z"), windowMinutes: 30 });
    expect(u.soon.map((x) => x.dueInMinutes)).toEqual([15]);
    const after = upcomingByTime(groups([blocker("rn2", ["n2"])]), { showId: "s1", currentOrder: 1, cues: night }, { ...base, nowMs: Date.parse("2026-11-02T00:02:00Z"), windowMinutes: 30 });
    expect(after.soon.map((x) => x.dueInMinutes)).toEqual([8]);
  });
  it("no show on air, or no cues: order only, with the reason", () => {
    expect(upcomingByTime(groups([blocker("r", ["c3"])]), { showId: null, currentOrder: null, cues: [] }, { ...base, nowMs: at("09:12") }).limitation).toMatch(/No show is on air/);
  });
});

describe("anchor after midnight (closure 1 R1, F2)", () => {
  const night = (labels: string[]) => labels.map((start, i) => ({ id: `n${i + 1}`, order: i + 1, start }));
  const cuesA = night(["11:50 PM", "12:05 AM", "12:10 AM", "12:15 AM", "12:20 AM"]);
  const nowAt = (iso: string) => Date.parse(`2026-11-02T${iso}:00Z`);
  const g5 = groups([blocker("need5", ["n5"])]);
  it("the reviewer's case: current cue after midnight, the last need is due in 14 minutes and is listed", () => {
    const u = upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15 });
    expect(u.orderOnly).toBe(false);
    expect(u.soon.map((x) => x.dueInMinutes)).toEqual([14]);
  });
  it("is the same whichever cue is current: anchor on the cue before midnight or after it gives the same answer", () => {
    for (const order of [1, 2, 3, 4]) {
      const u = upcomingByTime(g5, { showId: "s1", currentOrder: order, cues: cuesA }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15 });
      expect(u.soon.map((x) => x.dueInMinutes), `current ${order}`).toEqual([14]);
    }
  });
  it("an ordinary cue (and several) before the midnight crossing changes nothing; neither do two rollovers", () => {
    const many = night(["8:00 PM", "9:30 PM", "11:50 PM", "12:05 AM", "12:10 AM", "12:15 AM", "12:20 AM"]);
    const u = upcomingByTime(groups([blocker("last", ["n7"])]), { showId: "s1", currentOrder: 4, cues: many }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15 });
    expect(u.soon.map((x) => x.dueInMinutes)).toEqual([14]);
    // a show that runs past midnight twice (a two-day sheet): the second rollover is honoured as well
    const twoDays = night(["10:00 PM", "11:30 PM", "12:30 AM", "11:00 PM", "12:15 AM", "12:40 AM"]);
    const t = upcomingByTime(groups([blocker("late", ["n6"])]), { showId: "s1", currentOrder: 5, cues: twoDays }, { ...base, nowMs: Date.parse("2026-11-03T00:20:00Z"), windowMinutes: 30 });
    expect(t.soon.map((x) => x.dueInMinutes)).toEqual([20]);
  });
  it("the before-midnight behaviour, drift, Hold and overdue still work across the boundary", () => {
    const before = upcomingByTime(groups([blocker("rn2", ["n2"])]), { showId: "s1", currentOrder: 1, cues: cuesA }, { ...base, nowMs: Date.parse("2026-11-01T23:55:00Z"), windowMinutes: 30 });
    expect(before.soon.map((x) => x.dueInMinutes)).toEqual([10]);
    const late = upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15, driftMinutes: 5 });
    expect(late.soon).toEqual([]); // 14 + 5 minutes late = 19 > 15
    expect(upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15, driftMinutes: -3 }).soon.map((x) => x.dueInMinutes)).toEqual([11]);
    expect(upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, nowMs: nowAt("00:06"), windowMinutes: 15, paused: true }).limitation).toMatch(/on Hold/);
    const over = upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, nowMs: nowAt("00:24"), windowMinutes: 15 });
    expect(over.overdue.map((x) => x.dueInMinutes)).toEqual([-4]);
  });
  it("an event zone that sits across midnight in local time but not in UTC is read in the event's zone", () => {
    // 18:36 UTC is 00:06 the next day in Asia/Kolkata (+05:30).
    const u = upcomingByTime(g5, { showId: "s1", currentOrder: 2, cues: cuesA }, { ...base, tz: "Asia/Kolkata", nowMs: Date.parse("2026-11-01T18:36:00Z"), windowMinutes: 15 });
    expect(u.soon.map((x) => x.dueInMinutes)).toEqual([14]);
  });
  it("labels that go BACKWARDS by less than twelve hours are ambiguous, not a rollover: that cue is not placed and the rest are still placed", () => {
    const odd = night(["9:00 AM", "9:20 AM", "8:50 AM", "9:30 AM"]);
    const u = upcomingByTime(groups([blocker("bad", ["n3"]), blocker("fine", ["n4"])]), { showId: "s1", currentOrder: 1, cues: odd }, { ...base, tz: "UTC", nowMs: Date.parse("2026-11-02T09:05:00Z"), windowMinutes: 30 });
    expect(u.notPlaced.map((b) => b.requirementId)).toEqual(["bad"]);
    expect(u.soon.map((x) => x.blocker.requirementId)).toEqual(["fine"]);
    expect(u.limitation).toMatch(/out of order/);
  });
  it("an ambiguous ANCHOR falls back to the order-based view with the reason", () => {
    const odd = night(["9:00 AM", "9:20 AM", "8:50 AM"]);
    const u = upcomingByTime(groups([blocker("x", ["n3"])]), { showId: "s1", currentOrder: 3, cues: odd }, { ...base, nowMs: Date.parse("2026-11-02T09:05:00Z") });
    expect(u.orderOnly).toBe(true);
    expect(u.limitation).toMatch(/out of order/);
  });
});
