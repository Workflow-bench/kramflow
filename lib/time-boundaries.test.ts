import { describe, expect, it } from "vitest";
import { checkDuration, dayKeyIn, driftAgainstPlan, elapsedMinutes, formatWallClock, isValidZone, minuteOfDayIn, offsetMinutes, wallToInstant, wrapDeltaMinutes } from "./time-boundaries";

const NY = "America/New_York";
describe("zones", () => {
  it("the same instant reads as different wall clocks in different zones, and the event's zone wins over the runtime's", () => {
    const i = "2026-10-26T14:30:00Z";
    expect(minuteOfDayIn(i, NY)).toBe(10 * 60 + 30); // EDT, UTC-4
    expect(minuteOfDayIn(i, "Asia/Kolkata")).toBe(20 * 60); // UTC+5:30
    expect(minuteOfDayIn(i, "UTC")).toBe(14 * 60 + 30);
    expect(isValidZone("Mars/Olympus")).toBe(false);
    expect(isValidZone(NY)).toBe(true);
  });
  it("drift is computed against the event's zone: a laptop in another zone gets the same answer", () => {
    // planned 9:30 AM New York, actual 9:41 New York = 13:41Z
    expect(driftAgainstPlan("2026-10-26T13:41:00Z", 9 * 60 + 30, NY)).toBe(11);
    expect(driftAgainstPlan("2026-10-26T13:41:00Z", 9 * 60 + 30, "UTC")).not.toBe(11); // the old, browser-zone reading is a different number
  });
  it("offsets follow daylight saving", () => {
    expect(offsetMinutes(Date.parse("2026-01-15T12:00:00Z"), NY)).toBe(-300);
    expect(offsetMinutes(Date.parse("2026-07-15T12:00:00Z"), NY)).toBe(-240);
    expect(offsetMinutes(Date.parse("2026-07-15T12:00:00Z"), "Asia/Kolkata")).toBe(330);
  });
});

describe("wall clock to instant, across daylight saving", () => {
  it("an ordinary time resolves to exactly one instant", () => {
    expect(wallToInstant("2026-10-26", 9 * 60 + 30, NY)).toEqual({ instant: new Date("2026-10-26T13:30:00Z"), resolution: "ok" });
  });
  it("spring forward: 2:30 AM on 8 March 2026 does not exist; it is reported as a gap and pushed after the jump", () => {
    const r = wallToInstant("2026-03-08", 2 * 60 + 30, NY);
    expect(r.resolution).toBe("gap");
    expect(minuteOfDayIn(r.instant, NY)).toBe(3 * 60 + 30); // 3:30 EDT
  });
  it("fall back: 1:30 AM on 1 November 2026 happens twice; it is reported as ambiguous and the FIRST one is used", () => {
    const r = wallToInstant("2026-11-01", 60 + 30, NY);
    expect(r.resolution).toBe("ambiguous");
    expect(r.instant.toISOString()).toBe("2026-11-01T05:30:00.000Z"); // EDT (UTC-4), the first 1:30
  });
  it("midnight and multi-day: a cue at 25:30 (1:30 AM next day) rolls the calendar day; -30 minutes is the evening before", () => {
    expect(dayKeyIn(wallToInstant("2026-10-26", 25 * 60 + 30, NY).instant, NY)).toBe("2026-10-27");
    expect(minuteOfDayIn(wallToInstant("2026-10-26", 25 * 60 + 30, NY).instant, NY)).toBe(90);
    expect(dayKeyIn(wallToInstant("2026-10-26", -30, NY).instant, NY)).toBe("2026-10-25");
    expect(minuteOfDayIn(wallToInstant("2026-10-26", -30, NY).instant, NY)).toBe(23 * 60 + 30);
  });
  it("a zone with no daylight saving never reports gaps", () => {
    expect(wallToInstant("2026-03-08", 2 * 60 + 30, "Asia/Kolkata").resolution).toBe("ok");
  });
});

describe("deltas, rounding and durations", () => {
  it("a show that crosses midnight is minutes off, not ~23 hours; positive means behind", () => {
    expect(wrapDeltaMinutes(5, 23 * 60 + 55)).toBe(10);
    expect(wrapDeltaMinutes(23 * 60 + 55, 5)).toBe(-10);
    expect(wrapDeltaMinutes(600, 590)).toBe(10);
  });
  it("elapsed minutes round half away from zero and keep their sign", () => {
    expect(elapsedMinutes("2026-10-26T10:00:00Z", "2026-10-26T10:01:30Z")).toBe(2);
    expect(elapsedMinutes("2026-10-26T10:00:00Z", "2026-10-26T10:01:29Z")).toBe(1);
    expect(elapsedMinutes("2026-10-26T10:01:30Z", "2026-10-26T10:00:00Z")).toBe(-2);
    expect(elapsedMinutes("2026-10-26T10:00:00Z", "2026-10-26T10:00:00Z")).toBe(0);
  });
  it("durations: negative, non-numeric and over a day are named rather than silently bent", () => {
    expect(checkDuration(45)).toEqual({ ok: true, minutes: 45 });
    expect(checkDuration(44.6)).toEqual({ ok: true, minutes: 45 });
    expect(checkDuration(-5)).toMatchObject({ ok: false, reason: "negative", minutes: 0 });
    expect(checkDuration(Number.NaN)).toMatchObject({ ok: false, reason: "not-a-number" });
    expect(checkDuration(24 * 60 + 1)).toMatchObject({ ok: false, reason: "overflow", minutes: 1440 });
    expect(checkDuration(1440)).toEqual({ ok: true, minutes: 1440 });
  });
  it("12/24-hour labels in the event's zone", () => {
    expect(formatWallClock("2026-10-26T18:05:00Z", { tz: NY, format: "12h" })).toBe("2:05 PM");
    expect(formatWallClock("2026-10-26T18:05:00Z", { tz: NY, format: "24h" })).toBe("14:05");
    expect(formatWallClock("2026-10-26T04:05:00Z", { tz: NY, format: "24h" })).toBe("00:05");
  });
});
