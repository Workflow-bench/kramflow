import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DESTINATIONS } from "./destinations";

// Structural guards for the navigation cleanup: the registry is the single source for every list of destinations, and the labels people see
// are the same in the header, the page heading, More and the palette. Behaviour is proved in the mounted suites (qa/nav).
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("navigation wiring", () => {
  it("the header, the More list and the palette all read the registry; nothing keeps its own list of destinations", () => {
    expect(read("components/operator/event-nav.tsx")).toContain("DESTINATIONS");
    expect(read("components/operator/command-palette.tsx")).toContain("DESTINATIONS.map");
    expect(read("components/forms/navigation-prefs-panel.tsx")).toContain("DESTINATIONS");
    expect(read("components/operator/event-nav.tsx")).not.toMatch(/path: "\/operator\/cue-sheet"/);
    expect(read("components/operator/command-palette.tsx")).not.toContain('label: "Cue Sheet"');
    expect(read("components/operator/command-palette.tsx")).not.toContain('label: "Console"');
  });
  it("page headings for top-level destinations are the destination's registry label", () => {
    const labels = new Set(DESTINATIONS.map((d) => d.label));
    const titles: [string, string][] = [
      ["app/e/[eventId]/operator/page.tsx", "Run"], ["app/e/[eventId]/operator/cue-sheet/page.tsx", "Plan"], ["app/e/[eventId]/displays/page.tsx", "Displays"], ["app/e/[eventId]/settings/page.tsx", "Settings"],
      ["app/e/[eventId]/brief/page.tsx", "Brief"], ["app/e/[eventId]/reports/page.tsx", "Reports"], ["app/e/[eventId]/help/page.tsx", "Help"], ["app/e/[eventId]/lens/page.tsx", "Departments"], ["app/e/[eventId]/records/page.tsx", "Coordinate"],
      ["components/readiness/readiness-workspace.tsx", "Readiness"], ["components/readiness/script-page.tsx", "Script"],
    ];
    for (const [file, label] of titles) {
      expect(labels.has(label), label).toBe(true);
      expect(read(file), file).toContain(`title="${label}"`);
    }
  });
  it("Run: the rehearsal link is an action, the presence count says connections, the session picker says Active, Plan's says Viewing", () => {
    const run = read("app/e/[eventId]/operator/page.tsx");
    expect(run).toContain('aria-label="Open rehearsal"');
    expect(run).not.toContain('aria-label="Rehearsal Mode"');
    expect(run).not.toContain('>Rehearsal Mode<');
    expect(run).toContain("connections");
    expect(run).not.toMatch(/operators<|\} operators/);
    expect(read("components/operator/session-popover.tsx")).toContain("Active session:");
    expect(read("app/e/[eventId]/operator/cue-sheet/page.tsx")).toContain('data-session-picker-role="viewing"');
  });
  it("no fullscreen output or public page imports the shell", () => {
    for (const f of ["app/e/[eventId]/operator/cue-sheet/print/page.tsx", "app/e/[eventId]/operator/cue-sheet/emergency/page.tsx", "app/e/[eventId]/operator/cue-sheet/report/page.tsx"]) expect(read(f)).not.toContain("EventShellHeader");
  });
  it("sign out uses the one confirmed flow (useAuth().lock) in the Account menu and the palette", () => {
    expect(read("components/operator/account-menu.tsx")).toContain("lock()");
    expect(read("components/operator/command-palette.tsx")).toContain("lock()");
  });
  it("the shell clock is a leaf: the header itself does not subscribe to the per-second clock", () => {
    const h = read("components/operator/event-shell-header.tsx");
    expect(h).not.toContain("useClock");
    expect(h).toContain("<ShellClock");
  });
});
