import { describe, expect, it } from "vitest";
import { mergeKeepingMyEdits, canonicalOf, charCount, decodeBaseline, encodeBaseline, isCalendarDate, parseCurrent, parseDetailsRow, timezoneChoices, toDraft, validateDraft, type DetailsDraft } from "@/lib/domain/event-details";

const D = (o: Partial<DetailsDraft> = {}): DetailsDraft => ({ name: "Gala", eventDate: "", venue: "", timezone: "", timeFormat: "12h", ...o });

describe("calendar dates", () => {
  it("knows leap days and rejects impossible days", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2100-02-29")).toBe(false);
    expect(isCalendarDate("2026-04-31")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("2026-1-01")).toBe(false);
    expect(isCalendarDate("")).toBe(false);
    expect(isCalendarDate(null)).toBe(false);
  });
});

describe("draft validation", () => {
  it("requires a trimmed name and counts characters, not UTF-16 units", () => {
    expect(validateDraft(D({ name: "   " })).name).toBeTruthy();
    expect(validateDraft(D({ name: "  ok  " })).name).toBeUndefined();
    expect(validateDraft(D({ name: "😀".repeat(120) })).name).toBeUndefined();
    expect(validateDraft(D({ name: "😀".repeat(121) })).name).toMatch(/120/);
    expect(charCount("😀")).toBe(1);
  });
  it("bounds the venue at 200 and checks the date and zone", () => {
    expect(validateDraft(D({ venue: "v".repeat(200) })).venue).toBeUndefined();
    expect(validateDraft(D({ venue: "v".repeat(201) })).venue).toMatch(/200/);
    expect(validateDraft(D({ eventDate: "2027-02-29" })).event_date).toBeTruthy();
    expect(validateDraft(D({ eventDate: "2028-02-29" })).event_date).toBeUndefined();
    expect(validateDraft(D({ timezone: "Mars/Olympus" })).timezone).toBeTruthy();
    expect(validateDraft(D({ timezone: "UTC" })).timezone).toBeUndefined();
    expect(validateDraft(D({ timezone: "America/Phoenix" })).timezone).toBeUndefined();
  });
  it("canonical form is what the server will store: trimmed, empty = null", () => {
    expect(canonicalOf(D({ name: " A ", venue: "  ", eventDate: "", timezone: "" }))).toEqual({ name: "A", event_date: null, venue: null, timezone: null, time_format: "12h" });
  });
});

describe("a read is checked, never interpreted as blank data", () => {
  const ok = { id: "e1", name: "Gala", event_date: "2026-11-20", venue: null, timezone: "UTC", time_format: "24h" };
  it("accepts a good row", () => expect(parseDetailsRow(ok, "e1")).toEqual({ name: "Gala", event_date: "2026-11-20", venue: null, timezone: "UTC", time_format: "24h" }));
  it("refuses another event, a missing object, an error body and wrong types", () => {
    expect(parseDetailsRow({ ...ok, id: "e2" }, "e1")).toBeNull();
    expect(parseDetailsRow(undefined, "e1")).toBeNull();
    expect(parseDetailsRow({ ok: false, error: "x" }, "e1")).toBeNull();
    expect(parseDetailsRow({ ...ok, name: "" }, "e1")).toBeNull();
    expect(parseDetailsRow({ ...ok, name: 5 }, "e1")).toBeNull();
    expect(parseDetailsRow({ ...ok, event_date: "not-a-date" }, "e1")).toBeNull();
    expect(parseDetailsRow({ ...ok, venue: 3 }, "e1")).toBeNull();
    expect(parseDetailsRow({ ...ok, time_format: "military" }, "e1")).toBeNull();
  });
  it("absent is not null: a partial row is not a row; complete rows with null optional columns are valid", () => {
    expect(parseDetailsRow({ id: "e1", name: "Gala" }, "e1")).toBeNull();
    for (const k of ["event_date", "venue", "timezone"]) { const rest: Record<string, unknown> = { ...ok }; delete rest[k]; expect(parseDetailsRow(rest, "e1")).toBeNull(); }
    expect(parseDetailsRow({ id: "e1", name: "Gala", event_date: null, venue: null, timezone: null }, "e1")).toEqual({ name: "Gala", event_date: null, venue: null, timezone: null });
    expect(parseDetailsRow({ id: "e1", name: "Gala", event_date: undefined, venue: null, timezone: null }, "e1")).toBeNull(); // present-but-undefined is absent
    expect(parseCurrent({ name: "N" }, "e1")).toBeNull();
  });
  it("only time_format may be absent (a database without that column); null counts as absent and nothing is invented", () => {
    expect(parseDetailsRow({ id: "e1", name: "G", event_date: null, venue: null, timezone: null, time_format: null }, "e1")).toEqual({ name: "G", event_date: null, venue: null, timezone: null });
  });
  it("a database without the 12/24h column has no time_format (unknown, not invented)", () => {
    const rest = { id: ok.id, name: ok.name, event_date: ok.event_date, venue: ok.venue, timezone: ok.timezone };
    expect(parseDetailsRow(rest, "e1")).toEqual({ name: "Gala", event_date: "2026-11-20", venue: null, timezone: "UTC" });
  });
  it("a conflict's current values are read the same way", () => {
    expect(parseCurrent({ name: "N", event_date: null, venue: null, timezone: null }, "e1")).toMatchObject({ name: "N" });
    expect(parseCurrent("nope", "e1")).toBeNull();
  });
  it("round-trips through the baseline header, including non-ASCII", () => {
    const b = { name: "Gala Ünïcode 😀", event_date: null, venue: "Salle d'été, 12", timezone: "Asia/Kolkata", time_format: "24h" as const };
    const enc = encodeBaseline(b);
    expect(/^[A-Za-z0-9_-]+$/.test(enc)).toBe(true);
    expect(decodeBaseline(enc)).toEqual(b);
    expect(decodeBaseline("%%%")).toBeNull();
    expect(decodeBaseline(null)).toBeNull();
  });
  it("toDraft shows unset as empty and an unknown clock as 12-hour", () => expect(toDraft({ name: "G", event_date: null, venue: null, timezone: null })).toEqual({ name: "G", eventDate: "", venue: "", timezone: "", timeFormat: "12h" }));
});

describe("time zone choices", () => {
  it("always offers UTC and America/Phoenix, even when the runtime list lacks them or is missing", () => {
    for (const list of [null, [], ["Europe/Paris"]]) {
      const v = timezoneChoices("", list).map((o) => o.value);
      expect(v).toContain("UTC");
      expect(v).toContain("America/Phoenix");
    }
  });
  it("shows a valid stored zone the runtime does not list (an alias)", () => {
    expect(timezoneChoices("US/Pacific", ["Europe/Paris"]).map((o) => o.value)).toContain("US/Pacific");
  });
  it("never adds an unknown stored value", () => {
    expect(timezoneChoices("Mars/Olympus", ["Europe/Paris"]).map((o) => o.value)).not.toContain("Mars/Olympus");
  });
});

describe("after a conflict: keep my edits, take the rest from the stored values", () => {
  const opened = { name: "Gala", event_date: "2026-11-20", venue: "Hall", timezone: "UTC", time_format: "12h" as const };
  const stored = { name: "Gala (new)", event_date: "2026-12-01", venue: "Other hall", timezone: "UTC", time_format: "24h" as const };
  it("a field I edited stays mine; a field I did not touch takes the stored value", () => {
    const mine = toDraft({ ...opened, name: "My name" });
    expect(mergeKeepingMyEdits(mine, opened, stored)).toEqual({ name: "My name", eventDate: "2026-12-01", venue: "Other hall", timezone: "UTC", timeFormat: "24h" });
  });
  it("with no edits of mine the result is exactly the stored values", () => {
    expect(mergeKeepingMyEdits(toDraft(opened), opened, stored)).toEqual(toDraft(stored));
  });
  it("my deliberate clear is an edit and is kept", () => {
    const mine = { ...toDraft(opened), venue: "" };
    expect(mergeKeepingMyEdits(mine, opened, stored).venue).toBe("");
  });
});
