import { describe, expect, it } from "vitest";
import { resolveSetting, validateAccountDefaults, validateMetadata } from "./event-settings";

describe("resolveSetting (KF-023)", () => {
  it("nearest layer wins and says where it came from", () => {
    expect(resolveSetting("Europe/Paris", "Europe/London", "UTC")).toEqual({ value: "Europe/Paris", source: "event" });
    expect(resolveSetting(null, "Europe/London", "UTC")).toEqual({ value: "Europe/London", source: "account" });
    expect(resolveSetting("", undefined, "UTC")).toEqual({ value: "UTC", source: "built-in" });
  });
  it("an event's own value is never replaced by the account default, and false/0 are real values", () => {
    expect(resolveSetting(false, true, true)).toEqual({ value: false, source: "event" });
    expect(resolveSetting(0, 5, 9)).toEqual({ value: 0, source: "event" });
  });
});
describe("validateAccountDefaults", () => {
  it("accepts a real zone and format, null clears, and refuses unknown keys and zones", () => {
    expect(validateAccountDefaults({ timezone: "Europe/London", timeFormat: "24h" })).toEqual({ ok: true, value: { timezone: "Europe/London", timeFormat: "24h" } });
    expect(validateAccountDefaults({ timezone: null })).toEqual({ ok: true, value: { timezone: null } });
    expect(validateAccountDefaults({ timezone: "Mars/Base" }).ok).toBe(false);
    expect(validateAccountDefaults({ timeFormat: "36h" }).ok).toBe(false);
    expect(validateAccountDefaults({ priceTier: "gold" })).toEqual({ ok: false, error: "“priceTier” isn't a default that can be set." });
    expect(validateAccountDefaults([]).ok).toBe(false);
  });
});
describe("validateMetadata (KF-026)", () => {
  it("everything is optional; text is trimmed; labels de-duplicated; colour lower-cased", () => {
    expect(validateMetadata({})).toEqual({ ok: true, value: {} });
    expect(validateMetadata({ clientRef: " PO-17 ", labels: ["a", "a", "b"], brandColor: "#ABCDEF", locationDetail: "Dock 4" })).toEqual({ ok: true, value: { clientRef: "PO-17", labels: ["a", "b"], brandColor: "#abcdef", locationDetail: "Dock 4" } });
  });
  it("refuses CSS in the colour, over-long text, too many labels, control characters and unknown keys", () => {
    for (const bad of [{ brandColor: "red; background:url(x)" }, { brandColor: "#fff" }, { clientRef: "x".repeat(81) }, { notes: "a\u0000b" }, { labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }, { labels: [""] }, { sneaky: 1 }]) expect(validateMetadata(bad).ok, JSON.stringify(bad)).toBe(false);
  });
});
