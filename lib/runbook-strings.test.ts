import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-349: the runbooks quote what the screen says. If a string changes in the app, the runbook has to change with it.
// K1 (source text only): this does not show the screens render these strings; the mounted tests do for the Run controls.
const root = process.cwd();
const walk = (d: string): string[] => readdirSync(join(root, d)).flatMap((n) => { const p = `${d}/${n}`; return statSync(join(root, p)).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : [p]; });
const source = [...walk("app"), ...walk("components"), ...walk("lib")].filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\./.test(p)).map((p) => readFileSync(join(root, p), "utf8")).join("\n");
const runbook = readFileSync(join(root, "docs/runbooks/OPERATING-RUNBOOKS.md"), "utf8");

const QUOTED: string[] = [
  "Offline: live commands are stopped on this screen",
  "Uncertain: live commands are stopped on this screen",
  "You have control",
  "No one has control",
  "no renewal for",
  "Ask for control",
  "Take over",
  "Not saved. Your changes are still here.",
  "Not saved. Someone else changed the same thing.",
  "Not confirmed. This may or may not have saved.",
  "Unsaved changes",
  "Check what the server shows",
  "Send the same command again",
  "Emergency pack (print)",
  "You can watch the show but not run it",
  "Waiting for the first update.",
  "Stale: last update",
  "Reconnecting. Showing what was received",
  "Disconnected. Showing what was received",
];

describe("runbooks quote the real screen text (KF-349)", () => {
  it.each(QUOTED)("the app contains %j", (s) => {
    expect(source).toContain(s);
  });
  it.each(QUOTED.filter((s) => !["Take over", "no renewal for", "Waiting for the first update.", "Reconnecting. Showing what was received", "Disconnected. Showing what was received", "Stale: last update"].includes(s)))("the runbook quotes %j", (s) => {
    expect(runbook).toContain(s);
  });
  it("the runbook covers the six required situations", () => {
    for (const h of ["Hand over control", "Network lost", "stale", "save failed", "Access was revoked", "Emergency pack"]) expect(runbook.toLowerCase()).toContain(h.toLowerCase());
  });
});
