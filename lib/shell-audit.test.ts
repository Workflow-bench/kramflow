import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-029..034: structural guards over the real source for the shell and navigation rules. They keep the rules from eroding
// when a page is added; they do not replace looking at the screens (see the phone and 200%-text screenshots).
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (d: string): string[] => readdirSync(join(root, d)).flatMap((n) => { const p = `${d}/${n}`; return statSync(join(root, p)).isDirectory() ? walk(p) : [p]; });
// A page that only redirects (app/e/[eventId]/page.tsx chooses a landing screen, KF-037) renders nothing, so it has no shell to keep: it is checked separately below.
const REDIRECT_ONLY = ["app/e/[eventId]/page.tsx"];
const pages = walk("app/e/[eventId]").filter((p) => p.endsWith("/page.tsx") && !REDIRECT_ONLY.includes(p));

// How each in-event page keeps the event in view. A new page must be added here on purpose.
const CONTEXT: Record<string, "shell" | "shell-in-component" | "document-title" | "rehearsal-banner"> = {
  "app/e/[eventId]/settings/page.tsx": "shell",
  "app/e/[eventId]/displays/page.tsx": "shell",
  "app/e/[eventId]/broadcast/page.tsx": "shell",
  "app/e/[eventId]/operator/page.tsx": "shell",
  "app/e/[eventId]/remote/page.tsx": "shell",
  "app/e/[eventId]/operator/cue-sheet/page.tsx": "shell",
  "app/e/[eventId]/operator/cue-sheet/issues/page.tsx": "shell",
  "app/e/[eventId]/readiness/page.tsx": "shell-in-component",
  "app/e/[eventId]/script/page.tsx": "shell-in-component",
  "app/e/[eventId]/me/page.tsx": "shell-in-component",
  "app/e/[eventId]/lens/page.tsx": "shell",
  "app/e/[eventId]/records/page.tsx": "shell",
  "app/e/[eventId]/reports/page.tsx": "shell",
  "app/e/[eventId]/help/page.tsx": "shell",
  "app/e/[eventId]/brief/page.tsx": "shell", // R1 F7: handover brief and executive overview
  "app/e/[eventId]/readiness/call-sheet/page.tsx": "shell-in-component",
  "app/e/[eventId]/operator/cue-sheet/emergency/page.tsx": "document-title",
  "app/e/[eventId]/operator/cue-sheet/print/page.tsx": "document-title",
  "app/e/[eventId]/operator/cue-sheet/report/page.tsx": "document-title",
  "app/e/[eventId]/rehearsal/page.tsx": "rehearsal-banner",
};

describe("persistent event context (KF-029)", () => {
  it("every in-event page is accounted for", () => {
    expect(pages.sort()).toEqual(Object.keys(CONTEXT).sort());
  });
  it.each(Object.entries(CONTEXT))("%s keeps the event in view (%s)", (p, how) => {
    const src = read(p);
    if (how === "shell") expect(src).toContain("EventShellHeader");
    if (how === "shell-in-component") {
      const comp = src.match(/from "(@\/components\/readiness\/[a-z-]+)"/)?.[1];
      expect(comp, p).toBeTruthy();
      expect(read(comp!.replace("@/", "") + ".tsx")).toContain("EventShellHeader");
    }
    if (how === "document-title") expect(src).toMatch(/eventName|event\.name/);
    if (how === "rehearsal-banner") expect(read("components/rehearsal/rehearsal-view.tsx")).toContain("data-rehearsal-event");
  });
  it("the shell header always carries the event identity switcher, connection state and the workspace nav", () => {
    const h = read("components/operator/event-shell-header.tsx");
    for (const part of ["<EventIdentity", "<ConnectionBadge", "<EventNav"]) expect(h).toContain(part);
  });
});

describe("the event root only redirects (KF-037)", () => {
  it("renders no UI of its own and sends people to a screen that has the shell", () => {
    const src = read("app/e/[eventId]/page.tsx");
    expect(src).toContain("redirect(");
    expect(src).not.toMatch(/<[A-Z][A-Za-z]*[ />]/);
  });
});

describe("live work has its own surface (KF-030)", () => {
  it("the live controls are mounted on Run only, never on Plan, Readiness or Displays (rehearsal has its own not-live view)", () => {
    const users = walk("app").concat(walk("components")).filter((p) => /\.tsx$/.test(p) && /<ControlsPanel\b/.test(read(p)));
    expect(users.sort()).toEqual(["app/e/[eventId]/operator/page.tsx"]);
  });
  it("Run is a named destination in the registry, next to Plan and Readiness", () => {
    const reg = read("lib/nav/destinations.ts");
    for (const label of ["Plan", "Readiness", "Run", "Displays", "Settings"]) expect(reg).toContain(`label: "${label}"`);
  });
  it("on a phone Run shows what is live first, then the controls, then messages", () => {
    const run = read("app/e/[eventId]/operator/page.tsx");
    const mobile = run.slice(run.indexOf("// Mobile: not desktop's columns stacked vertically."));
    const at = (s: string) => mobile.indexOf(s);
    expect(at("<LiveDetailsPanel")).toBeGreaterThan(-1);
    expect(at("<LiveDetailsPanel")).toBeLessThan(at("<ControlsPanel"));
    expect(at("<ControlsPanel")).toBeLessThan(at("<MessagesPanel"));
  });
});

describe("state is words and icons, not colour alone (KF-032)", () => {
  it("every connection state has fixed words", () => {
    const b = read("components/ui/connection-badge.tsx");
    for (const w of ["COPY", "connected", "reconnecting"]) expect(b).toContain(w);
  });
  it("destinations carry a text label in the DOM at every width (the compact menu never relies on the icon)", () => {
    const nav = read("components/operator/event-nav.tsx");
    expect(nav).toContain("<span>{d.label}</span>");
    expect(nav).toContain("aria-current");
  });
});

describe("the nav marks the current page and names every destination (KF-033/034)", () => {
  it("one named navigation landmark; the current destination is aria-current=page", () => {
    const nav = read("components/operator/event-nav.tsx");
    expect(nav).toContain('aria-label="Event navigation"');
    expect(nav).toContain('aria-current={active ? "page" : undefined}');
  });
  it("when the core links cannot fit, the nav is one labelled disclosure that lists every destination; More holds the rest otherwise", () => {
    const nav = read("components/operator/event-nav.tsx");
    expect(nav).toContain('data-nav-trigger={compact ? "compact" : "more"}');
    expect(nav).toContain("aria-expanded");
    expect(nav).toContain("aria-controls");
  });
  it("every page heading that is a top-level destination uses the registry label", () => {
    const run = read("app/e/[eventId]/operator/page.tsx");
    const plan = read("app/e/[eventId]/operator/cue-sheet/page.tsx");
    expect(run).toContain('title="Run"');
    expect(plan).toContain('title="Plan"');
  });
});


// Presentation guards (navigation design refinement): the header is built from the shared Button family and one anatomy, not a bespoke toolbar.
describe("the shell header reuses the shared control families", () => {
  const nav = read("components/operator/event-nav.tsx");
  const header = read("components/operator/event-shell-header.tsx");
  const account = read("components/operator/account-menu.tsx");
  it("the current destination is the shared primary state and the rest are ghost, inside one hugging group; no bespoke selected ornament", () => {
    expect(nav).toContain('variant={row ? "ghost" : active ? "primary" : "ghost"}');
    expect(nav).toContain("rounded-full border border-line-soft bg-card/50");
    expect(nav).not.toMatch(/shadow-\[inset/);
    expect(nav).not.toMatch(/bg-current|h-1\.5 w-1\.5/); // no decorative dot
  });
  it("targets come from the shared size policy: no invisible ::after hit regions in the header controls", () => {
    for (const f of ["components/operator/event-nav.tsx", "components/operator/event-shell-header.tsx", "components/operator/account-menu.tsx", "components/operator/event-identity.tsx", "components/operator/session-popover.tsx"]) {
      expect(read(f), f).not.toMatch(/after:(absolute|-inset|inset)/);
    }
  });
  it("Account is the shared square icon Button, not a bespoke nested capsule", () => {
    expect(account).toContain('<Button');
    expect(account).toMatch(/size="sm"\s+square/);
    expect(account).not.toMatch(/rounded-full border border-line-soft bg-card\/50/);
  });
  it("one anatomy on every route: named areas for identity, title, status, Account, navigation and page context; no per-page layout switch", () => {
    for (const a of ["ident", "title", "stat", "acct", "nav", "page"]) expect(header).toContain(a);
    expect(header).not.toContain("xl:[grid-template-areas");
    expect(header).not.toMatch(/rich\s*\?\s*"md:grid/); // the md-and-up template is the same for plain and rich pages
  });
  it("no filler: the Run page no longer says 'Event workspace'", () => {
    expect(read("app/e/[eventId]/operator/page.tsx")).not.toContain("Event workspace");
  });
  it("no raw colours, font sizes or new shadows in the header components", () => {
    for (const src of [nav, header, account]) {
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toMatch(/text-\[\d+px\]/);
      expect(src).not.toMatch(/shadow-\[/);
    }
  });
});
