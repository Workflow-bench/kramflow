import { describe, expect, it } from "vitest";
import { buildIcs, fold, uidFor, type CallEntry } from "./ics";

const call = (o: Partial<CallEntry> = {}): CallEntry => ({ assignmentId: "a1", eventId: "e1", title: "Camera 1, call", startIso: "2026-11-01T08:00:00Z", endIso: "2026-11-01T10:00:00Z", location: "Stage door; north", callVersion: 1, eventZone: "Europe/London", role: "Camera 1", ...o });
const now = "2026-10-30T09:00:00Z";
describe("buildIcs (KF-307)", () => {
  it("writes UTC times, a stable UID, escaped text, CRLF lines and states that adding it is not an acceptance", () => {
    const s = buildIcs([call()], { nowIso: now });
    expect(s).toContain("DTSTART:20261101T080000Z");
    expect(s).toContain("DTEND:20261101T100000Z");
    expect(s).toContain(`UID:${uidFor(call())}`);
    expect(s).toContain("SUMMARY:Camera 1\\, call");
    expect(s).toContain("LOCATION:Stage door\\; north"); // RFC 5545 TEXT: a semicolon is escaped as backslash-semicolon
    expect(s).toContain("not an acceptance");
    expect(s).toContain("Event time zone: Europe/London");
    expect(s.split("\r\n").every((l) => l.length <= 75)).toBe(true);
    expect(s.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
  it("an update keeps the UID and raises SEQUENCE so the calendar replaces the old entry", () => {
    const a = buildIcs([call({ callVersion: 1 })], { nowIso: now });
    const b = buildIcs([call({ callVersion: 3, startIso: "2026-11-01T07:30:00Z" })], { nowIso: now });
    expect(a).toContain("SEQUENCE:0");
    expect(b).toContain("SEQUENCE:2");
    expect(b).toContain("UID:" + uidFor(call()));
  });
  it("a removed call is a CANCEL of the same UID; a mixed file stays PUBLISH with STATUS per event", () => {
    expect(buildIcs([call({ cancelled: true })], { nowIso: now })).toMatch(/METHOD:CANCEL[\s\S]*STATUS:CANCELLED/);
    const mixed = buildIcs([call(), call({ assignmentId: "a2", cancelled: true })], { nowIso: now });
    expect(mixed).toContain("METHOD:PUBLISH");
    expect(mixed).toContain("STATUS:CONFIRMED");
    expect(mixed).toContain("STATUS:CANCELLED");
  });
  it("no end gives a 30 minute call; an end before the start is ignored; an unusable start is left out; no zone says UTC", () => {
    expect(buildIcs([call({ endIso: null })], { nowIso: now })).toContain("DTEND:20261101T083000Z");
    expect(buildIcs([call({ endIso: "2026-11-01T07:00:00Z" })], { nowIso: now })).toContain("DTEND:20261101T083000Z");
    expect(buildIcs([call({ startIso: "garbage" })], { nowIso: now })).not.toContain("BEGIN:VEVENT");
    expect(buildIcs([call({ eventZone: null })], { nowIso: now })).toContain("no time zone set\\; this time is in UTC");
  });
  it("a midnight-crossing call keeps UTC instants, and folding never splits a multi-byte character", () => {
    expect(buildIcs([call({ startIso: "2026-11-01T23:30:00Z", endIso: "2026-11-02T01:00:00Z" })], { nowIso: now })).toContain("DTEND:20261102T010000Z");
    const f = fold("X:" + "é".repeat(60));
    for (const part of f.split("\r\n")) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(f.replace(/\r\n /g, "")).toBe("X:" + "é".repeat(60));
  });
});
