import { describe, expect, it } from "vitest";
import { buildDiagnostics, type DiagnosticsInput } from "@/lib/support/diagnostics";
import { clockLine, connectionLine, formatCaptured, internetLine, NA, readableSummary } from "@/lib/support/readable-summary";

const NOW = Date.UTC(2026, 10, 11, 2, 38, 10);
const base = (o: Partial<DiagnosticsInput> = {}) => buildDiagnostics({ build: "abc123", userAgent: "Mozilla/5.0 (X11) Chrome/130", viewport: { w: 1280, h: 800 }, online: true, clockOffsetMs: -50.7, clockHealth: "synced", connection: "connected", recent: [], eventId: "e1", planVersion: null, route: "/e/e1/settings", ...o }, NOW);
const rows = (b: ReturnType<typeof base>, tz = "UTC") => Object.fromEntries(readableSummary(b, { locale: "en-US", timeZone: tz }).rows.map((r) => [r.label, r.value]));

describe("readable support summary", () => {
  it("normal synchronized snapshot: labelled ordinary language, no JSON", () => {
    const s = readableSummary(base(), { locale: "en-US", timeZone: "UTC" });
    const r = Object.fromEntries(s.rows.map((x) => [x.label, x.value]));
    expect(r["Reference"]).toMatch(/^KF-/);
    expect(r["Captured at"]).toBe("Nov 11, 2026, 2:38:10 AM UTC");
    expect(r["Connection to the show"]).toBe("Connected when captured");
    expect(r["Internet status reported by this browser"]).toBe("This browser reports it is online");
    expect(r["Clock synchronization"]).toBe("Synchronized when captured. This browser was about 0.05 seconds behind the server (an estimate)");
    expect(r["App version"]).toBe("abc123");
    expect(r["Recent actions"]).toBe("No actions recorded in this tab");
    expect(s.text).not.toMatch(/[{}"]/);
    expect(s.text).not.toContain("Mozilla");
    expect(s.text).not.toContain("1280");
    expect(s.text).not.toContain("userAgent");
  });
  it("browser online is not presented as proof the show is current, and there is no health certification", () => {
    const s = readableSummary(base({ connection: "reconnecting", online: true }), { locale: "en-US", timeZone: "UTC" });
    expect(s.text).toContain("Reconnecting when captured");
    expect(s.text).toContain("does not prove that the app server or the live show is current");
    expect(s.text.toLowerCase()).not.toMatch(/healthy|all good|no errors|ok\b/);
  });
  it.each([["offline", "Not connected when captured"], ["unknown", NA], [undefined, NA], [5, NA]] as const)("connection %s", (c, want) => expect(connectionLine(c)).toBe(want));
  it.each([[true, "This browser reports it is online"], [false, "This browser reports it is offline"], [null, NA], ["yes", NA]] as const)("internet %s", (v, want) => expect(internetLine(v)).toBe(want));
  it("clock: only a synchronized reading with a finite offset is interpreted, with the existing sign (browser minus server)", () => {
    expect(clockLine({ health: "synced", offsetMs: 2500 })).toContain("about 2.50 seconds ahead of the server");
    expect(clockLine({ health: "synced", offsetMs: -12_340 })).toContain("about 12.3 seconds behind the server");
    expect(clockLine({ health: "synced", offsetMs: 1 })).toContain("About the same as the server");
    expect(clockLine({ health: "synced", offsetMs: null })).toContain("difference from the server was not available");
    expect(clockLine({ health: "synced", offsetMs: Number.NaN })).toContain("not available");
    expect(clockLine({ health: "synced", offsetMs: Infinity })).toContain("not available");
  });
  it("clock: stale, uncertain and unsynchronized readings say so and give no difference", () => {
    for (const [h, word] of [["stale", "Old"], ["uncertain", "Uncertain"], ["unsynchronized", "Not synchronized"]] as const) {
      const t = clockLine({ health: h, offsetMs: -50.7 });
      expect(t.startsWith(word)).toBe(true);
      expect(t).not.toMatch(/behind|ahead|about \d/);
    }
    expect(clockLine({})).toBe(NA);
    expect(clockLine({ health: "weird", offsetMs: 5 })).not.toMatch(/behind|ahead/);
  });
  it("missing build is Not available, never null or a guessed version", () => {
    for (const build of [null, "", "   "]) { const r = rows(base({ build: build as string | null })); expect(r["App version"]).toBe(NA); }
    expect(readableSummary(base({ build: null })).text).not.toMatch(/null|dev\b/);
  });
  it("recent actions: empty is not 'no errors'; non-empty is counted and listed in words, without codes", () => {
    const empty = rows(base());
    expect(empty["Recent actions"]).toBe("No actions recorded in this tab");
    const recent = [
      { at: "2026-11-11T02:00:00.000Z", kind: "session.id.archive", outcome: "confirmed" as const, code: null, attemptId: "a1" },
      { at: "2026-11-11T02:01:00.000Z", kind: "cue.id.cancel", outcome: "rejected" as const, code: "stale_version", attemptId: "a2" },
      { at: "2026-11-11T02:02:00.000Z", kind: "cue.id.copy", outcome: "unknown" as const, code: null, attemptId: "a3" },
    ];
    const s = readableSummary(base({ recent }), { locale: "en-US", timeZone: "UTC" });
    expect(s.rows.find((r) => r.label === "Recent actions")!.value).toBe("3 recorded in this tab (1 confirmed, 1 refused by the server, 1 outcome not known)");
    expect(s.actions).toEqual(["session.id.archive: confirmed", "cue.id.cancel: refused by the server", "cue.id.copy: outcome not known"]);
    expect(s.text).not.toContain("stale_version");
    expect(s.text.toLowerCase()).not.toContain("no errors");
  });
  it("only the 5 most recent actions are listed", () => {
    const recent = Array.from({ length: 9 }, (_, i) => ({ at: "2026-11-11T02:00:00.000Z", kind: `k${i}`, outcome: "confirmed" as const, code: null, attemptId: `a${i}` }));
    const s = readableSummary(base({ recent }));
    expect(s.actions).toEqual(["k4: confirmed", "k5: confirmed", "k6: confirmed", "k7: confirmed", "k8: confirmed"]);
    expect(s.rows.find((r) => r.label === "Recent actions")!.value).toContain("9 recorded");
  });
  it("captured time is readable and names its zone; an unusable value degrades", () => {
    expect(formatCaptured("2026-11-11T02:38:10.000Z", { locale: "en-US", timeZone: "America/Phoenix" })).toMatch(/Nov 10, 2026, 7:38:10 PM (MST|GMT-7)/);
    expect(formatCaptured("not a date")).toBe(NA);
    expect(formatCaptured(undefined)).toBe(NA);
    expect(formatCaptured("2026-11-11T02:38:10.000Z", { timeZone: "Not/AZone" })).toBe("2026-11-11 02:38:10 UTC");
  });
  it("malformed or partial bundles never throw", () => {
    const junk = [{}, { client: 5, clock: [], recent: "x", connection: {} }, { reference: 5, generatedAt: 7, client: { online: "maybe", build: 9 }, clock: { health: 3, offsetMs: "x" }, recent: [null, 4, { kind: 1, outcome: "zzz" }], notIncluded: [1, "ok"] }] as unknown[];
    for (const j of junk) {
      const s = readableSummary(j as never);
      expect(s.rows).toHaveLength(7);
      expect(typeof s.text).toBe("string");
    }
  });
  it("is derived from the bundle only: the same bundle always gives the same text, and it keeps the redaction", () => {
    const b = base({ userAgent: "x me@example.com y", route: "/e/e1/settings?token=abcd" });
    expect(readableSummary(b, { locale: "en-US", timeZone: "UTC" }).text).toBe(readableSummary(b, { locale: "en-US", timeZone: "UTC" }).text);
    expect(readableSummary(b).text).not.toContain("@");
    expect(readableSummary(b).text).not.toContain("token=");
  });
});
