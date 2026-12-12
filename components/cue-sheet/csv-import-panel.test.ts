import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sessionBackupUrl } from "@/lib/import/links";
import { CsvImportPanel } from "./csv-import-panel";

// Initial-state markup only. Typing, mapping, corrections, destinations, the
// destructive write's lifecycle and the backup link were exercised with real
// keystrokes in a real browser: qa/import-panel/import-panel.mounted.test.ts
// (skipped, loudly, where Chromium cannot launch). Nothing here writes anywhere.
const html = renderToStaticMarkup(createElement(CsvImportPanel, { eventId: "e1", eventName: "E", sessions: [], defaultSessionId: null, onDone: () => {}, onCancel: () => {} }));

describe("CSV / paste import panel (initial state)", () => {
  it("starts empty: a paste box, a file chooser, and a disabled Confirm; no preview, no writes", () => {
    expect(html).toContain('aria-label="Pasted table"');
    expect(html).toContain('aria-label="Choose a CSV or text file"');
    expect(html).toContain("never run or followed as instructions");
    expect(html).not.toContain("Import preview");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?Confirm import/);
  });
  it("has no unresolved-import card or backup link before anything is imported", () => {
    expect(html).not.toContain("Unresolved import");
    expect(html).not.toContain("Download the current session as CSV");
  });
});

describe("backup link builder", () => {
  it("encodes ids and always carries the event, the session, the full pack and the CSV format", () => {
    const u = new URL(sessionBackupUrl("ev/1 &x", "sess~a#b"), "http://app.test");
    expect(u.pathname).toBe("/api/cue-sheet/export");
    expect(Object.fromEntries(u.searchParams)).toEqual({ format: "csv", pack: "full", eventId: "ev/1 &x", sessionId: "sess~a#b" });
  });
});
