import { describe, expect, it } from "vitest";
import { computeRundownProjection, computeSessionTimingReport, formatClockTime } from "./timing";
import { driftMinutes, type LiveState, type Program, type Session } from "./types";

// KF-102 at the CALLER boundaries (drift, projection, report, clock labels), not only the pure helper. Times are checked in
// an event zone that is NOT the test runtime's, so a regression to "the browser's zone" fails here.
const NY = "America/New_York";
const prog = (id: string, order: number, start: string, end: string, minutes: number): Program =>
  ({ id, order, type: "item", title: id, scheduledStart: start, scheduledEnd: end, durationMinutes: minutes, status: "confirmed" }) as unknown as Program;
const session = (items: Program[]): Session => ({ id: "s", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "S", items, partitions: [] }) as unknown as Session;
const state = (over: Partial<LiveState> = {}): LiveState => ({ activeSessionId: "s", progressBySession: { s: { currentOrder: 1, startedAt: "2026-10-26T13:41:00Z" } }, pausedAt: null, alert: null, notesOverrides: {}, controllerId: null, controllerClaimedAt: null, itemActuals: {}, ...over });

describe("drift in the EVENT zone", () => {
  const p = prog("a", 1, "9:30 AM", "10:00 AM", 30);
  const st = state({ itemActuals: { a: { actualStart: "2026-10-26T13:41:00Z", actualEnd: null } } }); // 9:41 in New York
  it("is 11 minutes behind in New York whatever zone the browser is in", () => {
    expect(driftMinutes(p, st, NY)).toBe(11);
  });
  it("without a zone it keeps the old runtime-zone behaviour (compatible callers)", () => {
    expect(typeof driftMinutes(p, st)).toBe("number");
  });
});

describe("planned finish before Start is a wall-clock time in the event zone, across daylight saving", () => {
  it("a 12:00 PM planned end on a normal day is 16:00Z in New York (EDT)", () => {
    const s = session([prog("a", 1, "11:00 AM", "12:00 PM", 60)]);
    const pr = computeRundownProjection(s, state({ progressBySession: {} }), new Date("2026-10-26T12:00:00Z"), NY);
    expect(pr.finish).toEqual({ kind: "planned", at: "2026-10-26T16:00:00.000Z" });
  });
  it("on the day clocks go back (1 Nov 2026) the same label is an hour later in UTC", () => {
    const s = session([prog("a", 1, "11:00 AM", "12:00 PM", 60)]);
    const pr = computeRundownProjection(s, state({ progressBySession: {} }), new Date("2026-11-01T15:00:00Z"), NY);
    expect(pr.finish).toEqual({ kind: "planned", at: "2026-11-01T17:00:00.000Z" }); // EST, UTC-5
  });
  it("a planned end past midnight (a cue ending 12:30 AM) lands on the NEXT calendar day", () => {
    const s = session([prog("a", 1, "11:30 PM", "12:30 AM", 60)]);
    const pr = computeRundownProjection(s, state({ progressBySession: {} }), new Date("2026-10-26T20:00:00Z"), NY);
    expect(pr.finish).toEqual({ kind: "planned", at: "2026-10-27T04:30:00.000Z" }); // 12:30 AM on the 27th, New York
  });
});

describe("report variances and clock labels in the event zone and format", () => {
  it("finish variance is computed in the event zone", () => {
    const items = [prog("a", 1, "9:30 AM", "10:00 AM", 30)];
    const st = state({ progressBySession: { s: { currentOrder: 2, startedAt: null } }, itemActuals: { a: { actualStart: "2026-10-26T13:30:00Z", actualEnd: "2026-10-26T14:08:00Z" } } });
    const r = computeSessionTimingReport(session(items), st, NY);
    expect(r.startVarianceMinutes).toBe(0);
    expect(r.finishVarianceMinutes).toBe(8);
  });
  it("clock labels use the event's zone and 12/24-hour choice", () => {
    expect(formatClockTime("2026-10-26T18:05:00Z", { tz: NY, format: "12h" })).toBe("2:05 PM");
    expect(formatClockTime("2026-10-26T18:05:00Z", { tz: NY, format: "24h" })).toBe("14:05");
  });
});

describe("KF-104: the unused part of the live cue is never counted as time saved", () => {
  const items = [prog("a", 1, "9:30 AM", "9:40 AM", 10), prog("b", 2, "9:40 AM", "10:00 AM", 20)];
  it("two minutes into a 10-minute cue the projection still assumes the cue's FULL planned end; it is not credited the 8 unused minutes", () => {
    const now = new Date("2026-10-26T13:32:00Z");
    const st = state({ progressBySession: { s: { currentOrder: 1, startedAt: "2026-10-26T13:30:00Z" } }, itemActuals: { a: { actualStart: "2026-10-26T13:30:00Z", actualEnd: null } } });
    const pr = computeRundownProjection(session(items), st, now, NY);
    expect(pr.finish).toEqual({ kind: "projected", at: "2026-10-26T14:00:00.000Z" }); // now + 8 min left + 20 min to come
  });
  it("an overrunning cue adds nothing negative: the projection never moves EARLIER because a cue ran long", () => {
    const now = new Date("2026-10-26T13:45:00Z"); // 15 minutes into a 10-minute cue
    const st = state({ progressBySession: { s: { currentOrder: 1, startedAt: "2026-10-26T13:30:00Z" } }, itemActuals: { a: { actualStart: "2026-10-26T13:30:00Z", actualEnd: null } } });
    const pr = computeRundownProjection(session(items), st, now, NY);
    expect(pr.finish).toEqual({ kind: "projected", at: "2026-10-26T14:05:00.000Z" }); // now + 0 + 20
  });
  it("a hold moves the projected finish LATER by exactly the time held (the clock runs, the cue's remaining time does not)", () => {
    const st = (pausedAt: string | null) => state({ pausedAt, progressBySession: { s: { currentOrder: 1, startedAt: "2026-10-26T13:30:00Z" } }, itemActuals: { a: { actualStart: "2026-10-26T13:30:00Z", actualEnd: null } } });
    const heldAt = "2026-10-26T13:32:00Z";
    const at = (now: string) => computeRundownProjection(session(items), st(heldAt), new Date(now), NY).finish;
    const a = at("2026-10-26T13:33:00Z");
    const b = at("2026-10-26T13:38:00Z");
    expect(a.kind === "projected" && b.kind === "projected" && Date.parse(b.at) - Date.parse(a.at)).toBe(5 * 60_000);
  });
});
