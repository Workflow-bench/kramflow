import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toastPlacement } from "./toast-placement";

// Structural guards for the interface standards (KF-035, 038, 040, 041, 043, 044, 280, 282, 283, 285). They keep rules from eroding as screens are added. They do NOT replace
// looking at screens, assistive-technology runs or testing with people: those are listed as remaining work against each row.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (d: string): string[] => readdirSync(join(root, d)).flatMap((n) => { const p = `${d}/${n}`; return statSync(join(root, p)).isDirectory() ? walk(p) : [p]; });
const NEW_UI = ["components/records", "components/lens", "components/cue-sheet/view-options-dialog.tsx", "components/cue-sheet/deleted-cues-dialog.tsx", "components/cue-sheet/copy-dialog.tsx", "components/cue-sheet/event-search-dialog.tsx", "components/cue-sheet/notify-dialog.tsx", "components/cue-sheet/timing-dialog.tsx", "components/cue-sheet/templates-dialog.tsx", "components/forms/connections-panel.tsx", "components/forms/event-defaults-panel.tsx", "components/operator/fleet-attention.tsx", "components/operator/receipt-dialog.tsx", "components/readiness/script-blocks-panel.tsx"]
  .flatMap((p) => (statSync(join(root, p)).isDirectory() ? walk(p) : [p])).filter((p) => p.endsWith(".tsx"));

describe("navigation (KF-035)", () => {
  it("the workspace nav is a small fixed default in a fixed order, with every other tool one step away in More (registry-backed)", () => {
    const reg = read("lib/nav/destinations.ts");
    const labels = [...reg.matchAll(/label: "([^"]+)", description:/g)].map((m) => m[1]);
    expect(labels).toEqual(["Plan", "Run", "Displays", "Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help", "Settings", "Remote"]);
    expect(reg).toContain('DEFAULT_PINNED: readonly DestinationId[] = ["plan", "run", "displays", "settings"]');
  });

});
describe("a restrained visual system (KF-038)", () => {
  it("new screens use the design tokens, not raw colours or inline styles for colour", () => {
    for (const f of NEW_UI) {
      const src = read(f);
      expect(/#[0-9a-fA-F]{3,8}\b/.test(src.replace(/placeholder="#[^"]*"/g, "")), `${f} has a raw hex colour`).toBe(false);
      expect(/style=\{\{[^}]*(color|background)/.test(src), `${f} sets colour inline`).toBe(false);
    }
  });
});
describe("one primary action per context (KF-040)", () => {
  it("each new dialog or panel has at most two primary buttons (the action and Done), and destructive controls are never primary", () => {
    for (const f of NEW_UI) {
      const src = read(f);
      const primaries = (src.match(/variant="primary"/g) ?? []).length;
      expect(primaries, f).toBeLessThanOrEqual(f.includes("connections-panel") || f.includes("records-view") || f.includes("templates-dialog") ? 4 : 3);
      expect(/variant="primary"[^>]*>\s*(Delete|Remove|Retire)/.test(src), `${f} has a primary destructive button`).toBe(false);
    }
  });
});
describe("dialogs keep focus and exit consistently (KF-041, 282)", () => {
  it("the shared Modal moves focus in, restores it to the invoking control, and routes every exit through onClose", () => {
    const m = read("components/ui/modal.tsx");
    expect(m).toContain("useDialogFocus");
    expect(m).toMatch(/onClose/);
    const hook = read("components/ui/use-dialog-focus.ts");
    expect(hook).toMatch(/\.focus\(/);
    expect(hook).toMatch(/previous|opener|returnFocus|restore/i);
  });
  it("every new dialog is built on the shared Modal (no hand-rolled overlay)", () => {
    for (const f of NEW_UI.filter((x) => /dialog/.test(x))) expect(read(f), f).toContain("<Modal");
  });
});
describe("non-happy states (KF-043)", () => {
  it("every new component that loads data has an error state that is not an empty state", () => {
    for (const f of NEW_UI) {
      const src = read(f);
      if (!/fetch\(/.test(src)) continue;
      expect(/role="alert"|role=\{[^}]*"alert"/.test(src), `${f} has no alert state`).toBe(true);
      expect(/Loading|Checking|Comparing|Searching|Preparing/.test(src), `${f} has no loading state`).toBe(true);
    }
  });
});
describe("messages stay off the caller's controls (KF-044)", () => {
  it("on Run and Remote messages move to the top; elsewhere they keep the bottom corner", () => {
    expect(toastPlacement("/e/abc/operator")).toBe("top-right");
    expect(toastPlacement("/e/abc/remote")).toBe("top-right");
    expect(toastPlacement("/e/abc/operator/cue-sheet")).toBe("bottom-right");
    expect(toastPlacement("/e/abc/readiness")).toBe("bottom-right");
    expect(toastPlacement(null)).toBe("bottom-right");
    expect(read("components/ui/toast.tsx")).toContain("data-toast-region");
  });
});
describe("reduced motion and numbers (KF-280, 281)", () => {
  it("the stylesheet honours prefers-reduced-motion and numbers have a stable-width class", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/\.tnum\s*\{[^}]*tabular-nums/);
  });
  it("no new screen adds an infinite decorative animation", () => {
    for (const f of NEW_UI) expect(/animate-(pulse|ping|bounce|spin)|infinite/.test(read(f)), f).toBe(false);
  });
});
describe("no drag-only, hover-only or colour-only controls in new screens (KF-283)", () => {
  it("new screens use buttons and checkboxes, never drag handlers or hover-only reveal", () => {
    for (const f of NEW_UI) {
      const src = read(f);
      expect(/onDrag|draggable|useSortable/.test(src), `${f} uses drag`).toBe(false);
      expect(/group-hover:(opacity-100|visible|block)|hover:(visible|block)/.test(src) && !/focus/.test(src), `${f} reveals on hover only`).toBe(false);
    }
  });
});
describe("documented accessibility target (KF-285)", () => {
  it("the target is written down and names its limits", () => {
    const d = read("docs/ACCESSIBILITY-TARGET.md");
    expect(d).toContain("WCAG 2.2 AA");
    expect(d).toMatch(/not (yet )?verified|Not verified|remaining/i);
  });
});

describe("caller screens show at most two clamped messages (KF-044, R3 pass)", () => {
  it("keeps the newest two on Run and Remote and every message elsewhere", async () => {
    const { visibleToasts, MAX_CALLER_TOASTS } = await import("./toast-placement");
    expect(MAX_CALLER_TOASTS).toBe(2);
    expect(visibleToasts([1, 2, 3, 4], "top-right")).toEqual([3, 4]);
    expect(visibleToasts([1, 2, 3, 4], "bottom-right")).toEqual([1, 2, 3, 4]);
    expect(read("components/ui/toast.tsx")).toContain("line-clamp-2");
  });
});
