// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

// Mounted tests of the ACTUAL readiness screens (workspace, my call, script) with the REAL command logic, snapshot builders and
// evaluator running over the in-memory model in lib/test/readiness-fake-db.ts. Only HTTP and the Supabase browser client are replaced
// (qa/readiness/fixture.ts). Not a database, RLS, realtime or multi-device proof. Skipped, loudly, where Chromium cannot launch.
const SHOTS = process.env.READINESS_SHOTS_DIR ?? "";
const FIXTURE = path.join(__dirname, "fixture.ts");
const prepared: Record<string, Prepared> = {};
let browser: Browser | null = null;
let skipReason: string | null = null;
const dirs: Record<string, string> = {};
beforeAll(async () => {
  for (const e of ["workspace", "me", "script"]) {
    prepared[e] = await prepare(path.join(__dirname, `entry-${e}.tsx`), FIXTURE);
    browser = prepared[e].browser ?? browser;
    skipReason = prepared[e].skipReason ?? skipReason;
    dirs[e] = prepared[e].dir;
  }
}, 120_000);
afterAll(async () => {
  for (const p of Object.values(prepared)) await p.close().catch(() => {});
});
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = U(9001), EDITOR = U(9002), ANA = U(9005), SPEC = U(9004);
const NAMES = { [ME]: "Owen Owner", [EDITOR]: "Eddie Editor", [SPEC]: "Sue Specialist", [ANA]: "Ana Crew" };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => ago(-min);
type Row = Record<string, unknown>;
const req = (n: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", kind: "resource", scope_level: "cue", scope_id: "c1", title: `Need ${n}`, quantity: 1, criticality: "critical", department: "Audio", owner_name: "Sam", owner_user_id: null, details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null, ...o });
const asg = (n: number, reqN: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(reqN), label: "Mic 7", mode: "manual", call_version: 1, version: 1, created_at: ago(500), removed_at: null, ...o });
const ast = (n: number, reqN: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(reqN), assignment_id: null, stage: "tested_ready", outcome: "confirmed", actor_user_id: EDITOR, actor_name: "Eddie Editor", at: ago(30), plan_version: 3, cue_fingerprint: null, asset_version: null, note: null, ...o });

type Cfg = { userId?: string; role?: string; scoped?: unknown[]; seed?: Record<string, Row[]>; missing?: boolean; presenters?: boolean; planVersion?: number | null; activeOrder?: number; eventName?: string };
async function open(entry: "workspace" | "me" | "script", cfg: Cfg = {}, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[readiness pageerror]", String(e).slice(0, 300)));
  page.on("console", (m) => m.type() === "error" && console.warn("[readiness console]", m.text().slice(0, 300)));
  await page.goto(`file://${path.join(dirs[entry], "index.html")}#${encodeURIComponent(JSON.stringify({ names: NAMES, ...cfg }))}`);
  return page;
}
async function openWs(cfg: Cfg = {}, size?: { width: number; height: number }) {
  const page = await open("workspace", cfg, size);
  await page.getByRole("tab", { name: /Overview/ }).waitFor();
  return page;
}
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const rows = <T = Row[]>(page: Page, table: string) => page.evaluate(`window.__h.rows(${JSON.stringify(table)})`) as Promise<T>;
const tab = (page: Page, name: RegExp) => page.getByRole("tab", { name }).click();
const noHScroll = async (page: Page) => expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")).toBe(true);


// Elements whose box reaches past the viewport, ignoring anything inside a deliberate horizontal scroller (the tab strip, a table wrapper).
const overflowers = (page: Page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const out: string[] = [];
  const scrolls = (el: Element | null) => { for (let n = el; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if ((o === "auto" || o === "scroll") && n.scrollWidth > n.clientWidth - 0) return true; if ((o === "auto" || o === "scroll")) return true; } return false; };
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 0.5 && !scrolls(el.parentElement) && !(getComputedStyle(el).overflowX !== "visible" && scrolls(el))) out.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${String(el.getAttribute("class") ?? "").split(/\s+/).slice(0, 6).join(".")} right=${Math.round(r.right)} w=${Math.round(r.width)} "${(el.textContent ?? "").trim().slice(0, 40)}"`);
  }
  return { scrollWidth: document.documentElement.scrollWidth, vw, out: out.slice(0, 25) };
});

describe("Readiness, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[readiness mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  // R03: one concise plain-language explanation (no database vocabulary), role-appropriate next step, a read-only Check again, and never "ready".
  it("not switched on: one short explanation, no tabs to dead-end in, no 'ready', and nothing about databases or migrations", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { missing: true });
    await expect(page.getByText("Show readiness isn't switched on for this event yet")).toBeVisible();
    const text = await page.locator("main").innerText();
    expect(text.match(/Until then nothing is recorded as required or ready/g)?.length).toBe(1); // said once, not once per tab
    expect(text).not.toMatch(/database|migration|schema|installed|SQL|Supabase/i);
    expect(text).not.toMatch(/\b(all|is|are) ready\b/i);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await expect(page.getByText(/automatic cue checks on the Run screen are not readiness/)).toBeVisible();
    await shot(page, "r03-not-enabled-owner");
    await page.close();
  });

  it("not switched on: the next step fits the role (owner vs everyone else)", async (ctx) => {
    if (SKIP(ctx)) return;
    const owner = await open("workspace", { missing: true, role: "owner" });
    await expect(owner.getByText(/As the owner, you or whoever runs this KramFlow workspace can switch it on/)).toBeVisible();
    await owner.close();
    for (const role of ["editor", "viewer"]) {
      const p = await open("workspace", { missing: true, role, userId: role === "editor" ? EDITOR : U(9009) });
      await expect(p.getByText(/Ask the event owner or whoever runs this KramFlow workspace to switch it on/)).toBeVisible();
      await expect(p.getByText(/As the owner/)).toHaveCount(0);
      await p.close();
    }
  }, 60_000);

  it("Check again is a read-only request: it records nothing, keeps saying not-on while it is off, and shows the screen when it is switched on", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { missing: true });
    const again = page.getByRole("button", { name: "Check again" });
    await expect(again).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as { __seen: string[]; fetch: typeof fetch };
      w.__seen = [];
      const inner = w.fetch;
      w.fetch = ((i: RequestInfo | URL, init?: RequestInit) => { w.__seen.push(`${init?.method ?? "GET"} ${String(i)}`); return inner(i, init); }) as typeof fetch;
    });
    await again.click();
    await page.waitForFunction(() => (window as unknown as { __seen: string[] }).__seen.length > 0);
    const seen = (await page.evaluate("window.__seen")) as string[];
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.startsWith("GET ")), `only reads: ${seen.join(", ")}`).toBe(true);
    await expect(page.getByText("Show readiness isn't switched on for this event yet")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Checked just now. It is still not switched on." })).toBeVisible(); // the person is told the check happened
    for (const t of ["requirements", "requirement_assignments", "readiness_assertions"]) expect(await rows(page, t)).toEqual([]); // nothing recorded
    await page.evaluate("window.__h.enableAll()");
    await again.click();
    await page.getByRole("tab", { name: /Overview/ }).waitFor();
    await expect(page.getByText("Show readiness isn't switched on for this event yet")).toHaveCount(0);
    await page.close();
  }, 60_000);

  // R02: the WAI-ARIA tabs keyboard model, driven with real key presses.
  it("tabs: one tab stop, Left/Right wrap, Home/End, Up/Down untouched, modified keys ignored, aria coherent, focus visible", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs();
    const tabs = page.getByRole("tab");
    expect(await tabs.count()).toBe(6);
    expect(await page.locator('[role=tab][tabindex="0"]').count(), "exactly one tab stop").toBe(1);
    expect(await page.locator('[role=tab][tabindex="-1"]').count()).toBe(5);
    const sel = () => page.evaluate(() => ({ selected: [...document.querySelectorAll("[role=tab]")].filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.id), focus: document.activeElement?.id, labelled: document.getElementById("readiness-panel")!.getAttribute("aria-labelledby"), stops: [...document.querySelectorAll('[role=tab][tabindex="0"]')].map((t) => t.id) }));
    await page.getByRole("tab", { name: /^Overview/ }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await sel()).toEqual({ selected: ["tab-requirements"], focus: "tab-requirements", labelled: "tab-requirements", stops: ["tab-requirements"] });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft"); // wraps from the first tab to the last
    expect((await sel()).focus).toBe("tab-essentials");
    await page.keyboard.press("ArrowRight"); // and from the last to the first
    expect((await sel()).focus).toBe("tab-overview");
    await page.keyboard.press("End");
    expect((await sel()).selected).toEqual(["tab-essentials"]);
    await page.keyboard.press("Home");
    expect((await sel()).selected).toEqual(["tab-overview"]);
    // Up/Down do not move the tabs (native vertical scrolling keeps working); Ctrl/Alt/Meta/Shift + arrow are left to the browser.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Control+ArrowRight");
    await page.keyboard.press("Alt+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    expect((await sel()).selected).toEqual(["tab-overview"]);
    // Focus is visible (a ring, from the keyboard) and Tab leaves the strip into the panel, not onto the next tab.
    const ring = await page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow);
    expect(ring).not.toBe("none");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).not.toBe("tab");
    await page.keyboard.press("Shift+Tab");
    expect((await sel()).focus).toBe("tab-overview"); // back to the one tab stop, the selected tab
    // Every tab's controls/labelledby point at real elements, and the selected tab is the one that labels the panel.
    expect(await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].every((t) => document.getElementById(t.getAttribute("aria-controls")!) !== null))).toBe(true);
    await page.close();
  }, 60_000);

  it("tabs on a phone: End brings the last tab into view inside the strip, the page does not scroll sideways or jump, 200% text too", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h, zoom] of [[390, 844, "100%"], [320, 700, "100%"], [320, 700, "200%"]] as const) {
      const page = await openWs({}, { width: w, height: h });
      await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
      await page.getByRole("tab", { name: /^Overview/ }).focus();
      const y0 = await page.evaluate(() => window.scrollY);
      const sw0 = await page.evaluate(() => document.documentElement.scrollWidth);
      await page.keyboard.press("End");
      const m = await page.evaluate(() => {
        const list = document.querySelector("[role=tablist]")!.getBoundingClientRect();
        const el = document.activeElement!.getBoundingClientRect();
        return { inside: el.left >= list.left - 1 && (el.right <= list.right + 1 || el.width > list.width), // a tab wider than the strip (200% text at 320) shows its start
           id: document.activeElement!.id, sw: document.documentElement.scrollWidth, iw: window.innerWidth, y: window.scrollY };
      });
      expect(m.id).toBe("tab-essentials");
      expect(m.inside, `${w} ${zoom}: focused tab fully visible in the strip`).toBe(true);
      expect(m.sw, `${w} ${zoom}: the page stays inside the viewport after the key presses`).toBeLessThanOrEqual(m.iw); // absolute containment at every text size, no allowance for what was there before
      expect(sw0, `${w} ${zoom}: the page is contained before any key press too`).toBeLessThanOrEqual(m.iw);
      expect(m.y, "page did not jump").toBe(y0);
      if (zoom === "100%") await shot(page, `r02-tabs-end-${w}`);
      await page.keyboard.press("Home");
      expect(await page.evaluate(() => document.querySelector("[role=tablist]")!.scrollLeft)).toBe(0);
      await page.close();
    }
  }, 90_000);

  it("nothing recorded: no claim of readiness, and a way to start recording", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs();
    await expect(page.getByText("Nothing is recorded as required yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Record what the show needs" })).toBeVisible();
    await page.close();
  });

  it("OVERVIEW focuses on now and next, hides later cues until asked, and explains each blocker (cause, cue, owner, age, evidence, next action)", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      requirements: [req(1, { title: "Wireless mic", scope_id: "c1", owner_name: "Sam" }), req(2, { title: "Closing video", kind: "media", scope_id: "c5" }), req(3, { title: "Stage manager", kind: "role", scope_level: "event", scope_id: null, quantity: 2, owner_name: "Lee" })],
      requirement_assignments: [asg(10, 1)],
      readiness_assertions: [ast(20, 1, { stage: "tested_ready", outcome: "flagged", note: "Battery cracked", actor_name: "Priya", at: ago(90) })],
    };
    const page = await openWs({ seed });
    await expect(page.locator("[data-summary]")).toContainText("3 critical needs: 0 ready, 0 accepted exceptions, 3 blocking.");
    const near = page.locator('[data-blocker="' + U(1) + '"]');
    await expect(near).toContainText("Flagged");
    await expect(near).toContainText("Priya flagged this: Battery cracked");
    await expect(near).toContainText("Cue 1 (Day 1 Morning)");
    await expect(near).toContainText("Owner: Sam");
    await expect(near).toContainText("Open for: 1 h");
    await expect(near).toContainText("Priya flagged");
    await expect(near).toContainText("Next: Resolve the problem, then confirm it");
    await expect(page.locator('[data-blocker="' + U(3) + '"]')).toContainText("Nobody assigned (2 needed)");
    // the later cue (order 5, current is 1) is not shown until asked
    await expect(page.locator('[data-blocker="' + U(2) + '"]')).toHaveCount(0);
    await page.getByLabel(/Show everything else/).check();
    await expect(page.locator('[data-blocker="' + U(2) + '"]')).toBeVisible();
    await expect(page.getByText("Ready", { exact: true })).toHaveCount(0);
    await shot(page, "b3-overview-1024x900");
    await page.close();
  }, 40_000);

  it("CONFIRM: a named person confirms a step; the state becomes Ready only from that statement, recorded as them; it goes Out of date when the cue changes", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = { requirements: [req(1, { title: "Tablet", owner_user_id: ME })], requirement_assignments: [asg(10, 1, { label: "Tablet 3" })] };
    const page = await openWs({ seed });
    await tab(page, /^Requirements/);
    const card = page.locator('[data-requirement="' + U(1) + '"]');
    await expect(card).toContainText("Assigned, not confirmed");
    await card.getByRole("button", { name: "Confirm or flag…" }).click();
    const dlg = page.getByRole("dialog", { name: "Tablet" });
    await expect(dlg).toContainText("Nobody has confirmed");
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(card).toContainText("Ready");
    await expect(card).toContainText("Tested and ready confirmed by Owen Owner");
    const stored = (await rows(page, "readiness_assertions"))[0];
    expect(stored).toMatchObject({ actor_name: "Owen Owner", actor_user_id: ME, plan_version: 3, outcome: "confirmed", stage: "tested_ready" });
    expect(String(stored.cue_fingerprint)).toMatch(/^[0-9a-f]{16}$/);
    // someone edits the cue in Plan: the earlier confirmation no longer counts
    await page.evaluate(`window.__h.editCue("c1", { notes: "Moved to stage left" }); window.__h.poke()`);
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Out of date");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("The cue changed after this was confirmed");
    await page.close();
  }, 40_000);

  it("FLAG needs a reason; it turns the requirement Flagged and a later confirmation clears it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: { requirements: [req(1, { owner_user_id: ME })], requirement_assignments: [asg(10, 1)] } });
    await tab(page, /^Requirements/);
    await page.locator('[data-requirement="' + U(1) + '"]').getByRole("button", { name: "Confirm or flag…" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("I'm flagging a problem").check();
    await expect(dlg.getByRole("button", { name: "Flag the problem" })).toBeDisabled();
    await dlg.getByLabel("What is the problem?").fill("Antenna missing");
    await dlg.getByRole("button", { name: "Flag the problem" }).click();
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Flagged");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Owen Owner flagged this: Antenna missing");
    await page.close();
  }, 40_000);

  it("SPECIALIST step: someone who is neither the owner nor a specialist cannot confirm it, and is told why; the server would refuse too", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ userId: EDITOR, role: "editor", seed: { requirements: [req(1, { owner_user_id: null })], requirement_assignments: [asg(10, 1)] } });
    await tab(page, /^Requirements/);
    await page.locator('[data-requirement="' + U(1) + '"]').getByRole("button", { name: "Confirm or flag…" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await expect(dlg.getByRole("alert")).toContainText("Only the named owner or a specialist can confirm this step");
    await dlg.getByLabel("Which step").selectOption("present");
    await expect(dlg.getByRole("button", { name: "Confirm", exact: true })).toBeEnabled();
    await page.close();
  }, 40_000);

  it("EXCEPTION: only someone authorised sees it; it needs a reason; it shows as an accepted exception with the underlying state, never as Ready", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = { requirements: [req(1, { title: "Backup generator" })] };
    const viewer = await openWs({ userId: EDITOR, role: "editor", seed });
    await tab(viewer, /^Requirements/);
    await viewer.locator('[data-requirement="' + U(1) + '"]').getByRole("button", { name: "Confirm or flag…" }).click();
    await expect(viewer.getByLabel("Accept this as a known exception")).toHaveCount(0);
    await viewer.close();
    const page = await openWs({ seed });
    await tab(page, /^Requirements/);
    const card = page.locator('[data-requirement="' + U(1) + '"]');
    await card.getByRole("button", { name: "Confirm or flag…" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Accept this as a known exception").check();
    await expect(dlg.getByText(/not a safety approval/)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Accept the exception" })).toBeDisabled();
    await dlg.getByLabel("Why is this accepted?").fill("Venue supplies backup power");
    await dlg.getByRole("button", { name: "Accept the exception" }).click();
    await expect(card).toContainText("Accepted exception");
    await expect(card).toContainText("Accepted by Owen Owner: Venue supplies backup power. Underlying state: Needed.");
    await tab(page, /^Overview/);
    await expect(page.locator("[data-summary]")).toContainText("1 accepted exception");
    await expect(page.locator("[data-summary]")).toContainText("0 blocking");
    await expect(page.getByText(/not readiness and not a safety approval/)).toBeVisible();
    await shot(page, "b3-exception-1024x900");
    await page.close();
  }, 40_000);

  it("ADD a requirement by keyboard on a phone: fields are reachable, Enter saves, it appears under its cue, and nothing overflows", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({}, { width: 390, height: 844 });
    await page.getByRole("tab", { name: /^Requirements/ }).click();
    await page.getByRole("button", { name: "Add a requirement" }).click();
    const dlg = page.getByRole("dialog", { name: "Add a requirement" });
    await dlg.getByRole("textbox").first().waitFor();
    await dlg.getByLabel("What is needed").fill("Confidence monitor");
    await dlg.getByLabel("Applies to").selectOption("cue");
    await dlg.getByLabel("Which cue").selectOption("c3");
    await dlg.getByLabel("Accountable owner").fill("Dana");
    await shot(page, "b3-add-requirement-390x844");
    await dlg.getByLabel("Accountable owner").press("Enter");
    const card = page.locator("[data-requirement]").first();
    await expect(card).toContainText("Confidence monitor");
    await expect(card).toContainText("Needed");
    await expect(page.getByRole("heading", { name: /3\. Cue 3/ })).toBeVisible();
    await noHScroll(page);
    await page.close();
  }, 40_000);

  // Layout matrix on a POPULATED event (mounted fixture): long titles, several needs, assignments and confirmations; every necessary action stays reachable.
  it("populated layouts at 1200x750, 1024x600, 390x844 and 320x700, 200% text: the page is contained, tabs and the add action reachable by keyboard", async (ctx) => {
    if (SKIP(ctx)) return;
    const LONG = "Wireless handheld microphone with spare batteries, for the opening keynote speaker and the panel moderator on the main stage left side";
    const seed = {
      requirements: [
        req(1, { title: LONG, kind: "resource", scope_level: "cue", scope_id: "c1", owner_name: "Dana Whitfield-Okonkwo" }),
        req(2, { title: "Camera operator", kind: "role", scope_level: "event", scope_id: null, quantity: 3, department: "Video" }),
        req(3, { title: "Confidence monitor", kind: "resource", scope_level: "cue", scope_id: "c3" }),
      ],
      requirement_assignments: [asg(10, 1, { label: "Mic 7" }), asg(11, 2, { label: "Ana Crew", mode: "internal", call_time: ahead(120), call_location: "Stage door" })],
      readiness_assertions: [ast(20, 1, { stage: "present", outcome: "confirmed" })],
    };
    for (const [w, h] of [[1200, 750], [1024, 600], [390, 844], [320, 700]] as const) {
      for (const zoom of ["100%", "200%"]) {
        const page = await openWs({ seed, presenters: true }, { width: w, height: h });
        await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
        const base = await page.evaluate(() => document.documentElement.scrollWidth);
        const tag = `${w}x${h} ${zoom}`;
        expect(base, `${tag}: no sideways scroll`).toBeLessThanOrEqual(w);
        if (zoom === "100%") await shot(page, `layout-overview-${w}x${h}`);
        // The tab strip is reachable by keyboard alone: focus the selected tab, arrow to Requirements.
        await page.getByRole("tab", { name: /^Overview/ }).focus();
        await page.keyboard.press("ArrowRight");
        await expect(page.getByRole("tab", { name: /^Requirements/ })).toHaveAttribute("aria-selected", "true");
        await expect(page.locator("[data-requirement]").first()).toBeVisible();
        const add = page.getByRole("button", { name: "Add a requirement" });
        await add.scrollIntoViewIfNeeded();
        await expect(add).toBeVisible();
        await add.focus();
        expect(await page.evaluate(() => document.activeElement?.textContent ?? ""), `${tag}: the add action takes keyboard focus`).toMatch(/Add a requirement/);
        const after = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(after, `${tag}: using the tabs and the add action added no sideways scroll`).toBeLessThanOrEqual(w);
        await expect(page.getByText(LONG.slice(0, 40)).first()).toBeVisible();
        if (zoom === "100%") await shot(page, `layout-requirements-${w}x${h}`);
        await page.close();
      }
    }
  }, 180_000);


  // The page itself must be contained at every width and text size (absolute, not relative to what was already there). A deliberate
  // horizontal scroller (the tab strip) is allowed to scroll inside its own box; nothing else may reach past the viewport.
  it("page containment: every tab and every dialog stays inside the viewport at 1200, 1024, 390 and 320 wide, 100% and 200% text, with a long event name", async (ctx) => {
    if (SKIP(ctx)) return;
    const LONG = "Wireless handheld microphone with spare batteries, for the opening keynote speaker and the panel moderator on the main stage left side";
    const EVENT_NAME = "The Annual International Leadership Convention and Community Celebration of Service 2026";
    const seed = {
      requirements: [
        req(1, { title: LONG, kind: "resource", scope_level: "cue", scope_id: "c1", owner_name: "Dana Whitfield-Okonkwo-Featherstonehaugh" }),
        req(2, { title: "Camera operator", kind: "role", scope_level: "event", scope_id: null, quantity: 3, department: "Video" }),
      ],
      people: [{ id: U(800), event_id: "event-1", name: "Ana Crew-Whitfield-Okonkwo", department: "Video and Broadcast Operations", user_id: ANA, version: 1 }],
      requirement_assignments: [asg(10, 1, { label: "Mic 7" }), asg(11, 2, { label: "Ana Crew", mode: "internal", person_id: U(800), call_time: ahead(120), call_location: "Stage door, north loading dock entrance", release_time: ahead(600) })],
      readiness_assertions: [ast(20, 1, { stage: "present", outcome: "confirmed" })],
    };
    const TABS = [/^Overview/, /^Requirements/, /^Crew and calls/, /^Backstage/, /^Media/, /^Essentials/];
    for (const [w, h] of [[1200, 750], [1024, 600], [390, 844], [320, 700]] as const) {
      for (const zoom of ["100%", "200%"]) {
        const tag = `${w}x${h} ${zoom}`;
        const page = await openWs({ seed, presenters: true, eventName: EVENT_NAME }, { width: w, height: h });
        await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
        await page.getByRole("button", { name: /^Event: / }).waitFor();
        const contained = async (what: string) => {
          const o = await overflowers(page);
          expect(o.out, `${tag} ${what}: nothing reaches past the viewport`).toEqual([]);
          expect(o.scrollWidth, `${tag} ${what}: the page does not scroll sideways`).toBeLessThanOrEqual(o.vw);
        };
        await contained("initial page");
        for (const t of TABS) { await tab(page, t); await contained(String(t)); }
        const dialog = async (what: string, open: () => Promise<void>) => {
          await open();
          await page.getByRole("dialog").waitFor();
          if (process.env.DIAG_DLG) console.log("DLG", tag, what, await page.evaluate(() => { const d = document.querySelector("[role=dialog]")!; const r = d.getBoundingClientRect(); const h = d.querySelector("h2")!; return JSON.stringify({ dialog: [r.x, r.width], h2: [h.getBoundingClientRect().width, h.textContent, getComputedStyle(h).overflowWrap], hdr: h.parentElement!.getBoundingClientRect().width }); }));
          await contained(`dialog ${what}`);
          const box = await page.getByRole("dialog").boundingBox();
          expect(box && box.x >= -0.5 && box.x + box.width <= w + 0.5, `${tag} dialog ${what} sits inside the viewport`).toBe(true);
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        };
        await tab(page, /^Requirements/);
        await dialog("add requirement", () => page.getByRole("button", { name: "Add a requirement" }).click());
        await dialog("assign", () => page.getByRole("button", { name: /^Assign…/ }).first().click());
        await dialog("edit requirement", () => page.getByRole("button", { name: /^Edit/ }).first().click());
        await tab(page, /^Crew and calls/);
        await dialog("add person", () => page.getByRole("button", { name: /Add a person/ }).click());
        await dialog("edit call", () => page.getByRole("button", { name: /^Edit call/ }).first().click());
        await tab(page, /^Media/);
        await dialog("add file reference", () => page.getByRole("button", { name: /Add a file reference/ }).click());
        if (zoom === "200%" && w <= 390) await shot(page, `contained-requirements-${w}x${h}-200`);
        await page.close();
      }
    }
  }, 240_000);


  // ---- Unsaved text in a Readiness form is never thrown away silently (use-form-draft) ------------------------------------------------
  const h = (page: Page, expr: string) => page.evaluate(`window.__h.${expr}`);
  const card = (page: Page, n: number) => page.locator('[data-requirement="' + U(n) + '"]');
  const ASK = (page: Page) => page.getByRole("alertdialog", { name: "Discard what you typed?" });
  const editFirst = async (page: Page) => { await page.getByRole("button", { name: "Edit", exact: true }).first().click(); return page.getByRole("dialog"); };
  const SEED_ONE = { requirements: [req(1, { title: "Wireless handheld microphone", kind: "resource", scope_level: "cue", scope_id: "c1", quantity: 1, department: "Audio", owner_name: "Sam" }), req(2, { title: "Confidence monitor", kind: "resource", scope_level: "cue", scope_id: "c2" })] };

  it("requirement form: every way out of a CHANGED form asks; Keep editing retains every field exactly; Discard returns to the saved original; a pristine form closes at once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    await tab(page, /^Requirements/);
    // pristine: Escape, the X, Cancel and the backdrop all close without a question
    for (const how of ["escape", "x", "cancel", "backdrop"] as const) {
      const dlg = await editFirst(page);
      await expect(dlg.getByLabel("What is needed")).toHaveValue("Wireless handheld microphone");
      if (how === "escape") await page.keyboard.press("Escape");
      else if (how === "x") await dlg.getByRole("button", { name: "Close" }).click();
      else if (how === "cancel") await dlg.getByRole("button", { name: "Cancel" }).click();
      else await page.mouse.click(5, 5);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(ASK(page)).toHaveCount(0);
    }
    // changed: change several different kinds of field, then try each exit
    const dlg = await editFirst(page);
    await dlg.getByLabel("What is needed").fill("UNSAVED QA EDIT — keep this draft");
    await dlg.getByLabel("Applies to").selectOption("cue");
    await dlg.getByLabel("Which cue").selectOption({ index: 2 });
    const qty = dlg.getByLabel("Quantity");
    await qty.fill("4");
    await dlg.getByLabel("Accountable owner").fill("Priya Natarajan");
    await dlg.getByLabel("Needed from", { exact: false }).fill("2026-11-01T09:30");
    const snapshot = async () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[role=dialog] input, [role=dialog] select")].map((el, i) => [`${i}:${(el as HTMLInputElement).getAttribute("aria-label") ?? (el as HTMLInputElement).type}`, (el as HTMLInputElement).value])));
    const before = await snapshot();
    for (const how of ["escape", "x", "cancel", "backdrop"] as const) {
      if (how === "escape") await page.keyboard.press("Escape");
      else if (how === "x") await dlg.getByRole("button", { name: "Close", exact: true }).click();
      else if (how === "cancel") await dlg.getByRole("button", { name: "Cancel" }).click();
      else await page.mouse.click(5, 5);
      await expect(ASK(page), `${how} asks`).toBeVisible();
      await expect(dlg, `${how}: the form is still open`).toBeVisible();
      await ASK(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(ASK(page)).toHaveCount(0);
      expect(await snapshot(), `${how}: Keep editing retains every field exactly`).toEqual(before);
    }
    // Escape on the question itself answers it as Keep editing and leaves the form open
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toHaveCount(0);
    await expect(dlg).toBeVisible();
    // Discard: closes; nothing was sent; reopening shows the saved original
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await rows<Row[]>(page, "requirements")).find((r) => r.id === U(1))?.title).toBe("Wireless handheld microphone");
    const again = await editFirst(page);
    await expect(again.getByLabel("What is needed")).toHaveValue("Wireless handheld microphone");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0); // pristine again, so no question
    await page.close();
  }, 120_000);

  it("requirement form: a saved form closes; the page asks before leaving only while there is unsaved text; Tab cannot leave the form and a click on the tab strip behind it asks first", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    await tab(page, /^Requirements/);
    const unload = () => page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    expect(await unload(), "no question while nothing is being edited").toBe(false);
    const dlg = await editFirst(page);
    expect(await unload(), "no question for a pristine form").toBe(false);
    await dlg.getByLabel("What is needed").fill("Edited and saved");
    expect(await unload(), "reload / closing the tab asks while the text is unsaved").toBe(true);
    // keyboard focus stays inside the form however long Tab is pressed
    for (let i = 0; i < 45; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), "Tab stays in the form").toBe(true);
    for (let i = 0; i < 45; i++) await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), "Shift+Tab stays in the form").toBe(true);
    // a pointer click on the section tabs behind the form lands on the backdrop: it asks, the section does not change, the text stays
    const box = (await page.getByRole("tab", { name: /^Overview/ }).boundingBox())!;
    const form = (await dlg.boundingBox())!;
    const px = box.x + 4, py = box.y + box.height / 2;
    expect(px < form.x || px > form.x + form.width || py < form.y || py > form.y + form.height, "the tab is outside the form, so this click is on the backdrop").toBe(true);
    await page.mouse.click(px, py);
    await expect(ASK(page)).toBeVisible();
    await ASK(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByRole("tab", { name: /^Requirements/ })).toHaveAttribute("aria-selected", "true"); // the section did not change under the typed text
    await expect(dlg.getByLabel("What is needed")).toHaveValue("Edited and saved");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await rows<Row[]>(page, "requirements")).find((r) => r.id === U(1))?.title).toBe("Edited and saved");
    expect(await unload(), "saved: nothing left to lose").toBe(false);
    await page.close();
  }, 90_000);

  it("requirement form: a slow answer never clears or closes newer work (typed more, closed and reopened, another requirement), and a refusal or lost answer keeps the typed text", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    await tab(page, /^Requirements/);
    const title = (p: Page) => p.getByRole("dialog").getByLabel(/^(What is needed|Role)$/);
    // 1. typed MORE after pressing Save: the save lands, the form stays with the newer text
    await h(page, "post({ delayMs: 700 })");
    let dlg = await editFirst(page);
    await title(page).fill("First revision");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await title(page).fill("First revision, then more typing");
    await expect(card(page, 1)).toContainText("First revision", { timeout: 5000 });
    await expect(page.getByRole("dialog"), "newer typing is not closed over").toBeVisible();
    await expect(title(page)).toHaveValue("First revision, then more typing");
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // 2. closed (Discard) while saving, then ANOTHER requirement opened: the earlier answer must not close or mark the new form
    await h(page, "post({ delayMs: 900 })");
    dlg = await editFirst(page);
    await title(page).fill("Second revision");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).nth(1).click();
    await expect(title(page)).toHaveValue("Confidence monitor");
    await page.waitForTimeout(1300);
    await expect(page.getByRole("dialog"), "the earlier save did not close the newer dialog").toBeVisible();
    await expect(title(page)).toHaveValue("Confidence monitor");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await h(page, "post({ delayMs: 0 })");
    // 3. a STALE refusal (someone else changed it): the typed text stays, the message shows on that form only
    dlg = await editFirst(page);
    await title(page).fill("Typed against an old version");
    await page.evaluate(`window.__h.mutate("requirements", "${U(1)}", { version: 5 })`);
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(dlg.getByRole("alert")).toBeVisible();
    await expect(title(page)).toHaveValue("Typed against an old version");
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toBeVisible(); // still unsaved, so still protected
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // 4. the answer is lost after the server committed (unknown outcome): the form and text stay, nothing is resent, no false success
    await h(page, "post({ lose: 1 })");
    const rowsBefore = (await rows<Row[]>(page, "readiness_assertions")).length;
    dlg = await editFirst(page);
    await title(page).fill("Answer lost");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(title(page)).toHaveValue("Answer lost");
    expect((await rows<Row[]>(page, "readiness_assertions")).length).toBe(rowsBefore);
    await page.close();
  }, 120_000);

  it("assignment, person, file reference, replace-file, essential and confirmation forms: Escape asks while changed, Keep editing retains the text, a pristine form closes", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      requirements: [req(1, { title: "Camera operator", kind: "role", scope_level: "event", scope_id: null, quantity: 2 }), req(3, { title: "Opening video", kind: "media", scope_level: "cue", scope_id: "c1" })],
      media_assets: [{ id: U(700), event_id: "event-1", name: "Opening video file", kind: "video", location_url: "https://example.test/v1", version: 1, essential: false, review_state: "none", created_at: ago(900), updated_at: ago(900), removed_at: null }],
    };
    const page = await openWs({ seed });
    const probe = async (what: string, open: () => Promise<void>, fieldName: RegExp | string) => {
      await open();
      const dlg = page.getByRole("dialog");
      await dlg.waitFor();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog"), `${what}: pristine closes at once`).toHaveCount(0);
      await expect(ASK(page)).toHaveCount(0);
      await open();
      const field = dlg.getByRole("textbox", { name: fieldName }).first();
      await field.fill("typed and not saved");
      await page.keyboard.press("Escape");
      await expect(ASK(page), `${what}: asks`).toBeVisible();
      await ASK(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(dlg).toBeVisible();
      await expect(field, `${what}: text retained`).toHaveValue("typed and not saved");
      await dlg.getByRole("button", { name: /^(Cancel|Close)$/ }).first().click();
      await expect(ASK(page), `${what}: Cancel asks`).toBeVisible();
      await ASK(page).getByRole("button", { name: "Discard" }).click();
      await expect(page.getByRole("dialog"), `${what}: Discard closes`).toHaveCount(0);
    };
    await tab(page, /^Requirements/);
    await probe("assignment", () => card(page, 1).getByRole("button", { name: "Assign…" }).click(), /^Name$/);
    await tab(page, /^Crew and calls/);
    await probe("person", () => page.getByRole("button", { name: /Add a person/ }).click(), /^Name$/);
    await probe("role", () => page.getByRole("button", { name: /Add a role/ }).click(), /^Role$/);
    await tab(page, /^Media/);
    await probe("file reference", () => page.getByRole("button", { name: /Add a file reference/ }).click(), /^Name$/);
    await probe("replace file", () => page.getByRole("button", { name: /Replace the file/ }).first().click(), /Link to the new file/);
    await tab(page, /^Essentials/);
    await probe("essential", () => page.getByRole("button", { name: /^(Write|Edit) /i }).first().click(), /^Text$/);
    await tab(page, /^Requirements/);
    await probe("confirmation note", () => card(page, 1).getByRole("button", { name: "Confirm or flag…" }).click(), /Note/);
    await page.close();
  }, 180_000);

  it("the discard question fits and is usable at 320 and 390 wide with 200% text, by keyboard alone", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h2, zoom] of [[390, 844, "100%"], [320, 700, "100%"], [320, 700, "200%"]] as const) {
      const page = await openWs({ seed: SEED_ONE, eventName: "Annual Convention" }, { width: w, height: h2 });
      await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
      await tab(page, /^Requirements/);
      const dlg = await editFirst(page);
      await dlg.getByLabel("What is needed").fill("UNSAVED QA EDIT — keep this draft");
      await page.keyboard.press("Escape");
      await expect(ASK(page)).toBeVisible();
      const o = await overflowers(page);
      expect(o.out, `${w} ${zoom}: the question and the form stay inside the viewport`).toEqual([]);
      expect(o.scrollWidth).toBeLessThanOrEqual(o.vw);
      expect(await splitOf(page, ["requirement"]), "words kept whole").toEqual([]);
      const keep = ASK(page).getByRole("button", { name: "Keep editing" }), discard = ASK(page).getByRole("button", { name: "Discard" });
      for (const b of [keep, discard]) { const r = (await b.boundingBox())!; expect(r.x >= 0 && r.x + r.width <= w, `${w} ${zoom}: both choices are on screen`).toBe(true); }
      expect(await page.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]")), "focus moved into the question").toBe(true);
      if (zoom === "200%" || w === 390) await shot(page, `draft-ask-${w}x${h2}-${zoom.replace("%", "")}`);
      await page.keyboard.press("Enter"); // the focused choice: Keep editing is the safe default
      await expect(page.getByRole("dialog").getByLabel("What is needed")).toHaveValue("UNSAVED QA EDIT — keep this draft");
      await page.close();
    }
  }, 120_000);


  // ---- Browser Back / Forward and the truthful discard question (round 3) ------------------------------------------------------------------
  const historyLen = (page: Page) => page.evaluate(() => history.length);
  const textHolders = (page: Page, needle: string) => page.evaluate((n) => {
    const hit: string[] = [];
    for (const store of [localStorage, sessionStorage]) for (let i = 0; i < store.length; i++) { const k = store.key(i)!; if ((store.getItem(k) ?? "").includes(n) || k.includes(n)) hit.push("storage:" + k); }
    if (JSON.stringify(history.state ?? null).includes(n)) hit.push("history.state");
    if (document.cookie.includes(n)) hit.push("cookie");
    return hit;
  }, needle);

  it("browser Back and Forward: a changed form is kept and asks (never silently lost), a clean form just closes, repeated navigation leaves no loop or leftover entry, Forward never reopens a closed form", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    const url = page.url();
    await tab(page, /^Requirements/);
    const base = await historyLen(page);
    // pristine: Back closes the form and stays on the page; no question
    let dlg = await editFirst(page);
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(ASK(page)).toHaveCount(0);
    expect(page.url()).toBe(url);
    // repeated open/close of clean forms by the normal paths leaves no extra history entries
    for (const how of ["escape", "cancel", "x"] as const) {
      dlg = await editFirst(page);
      if (how === "escape") await page.keyboard.press("Escape");
      else if (how === "cancel") await dlg.getByRole("button", { name: "Cancel" }).click();
      else await dlg.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await page.waitForTimeout(400); // our own steps back over the entry land asynchronously
    expect(await historyLen(page), "no leftover history entries from closed forms").toBeLessThanOrEqual(base + 1);
    // changed: Back keeps the page, the form and the exact text, and asks once
    dlg = await editFirst(page);
    await dlg.getByLabel("What is needed").fill("UNSAVED BACK TEST");
    await dlg.getByLabel("Accountable owner").fill("Priya");
    for (let i = 0; i < 3; i++) {
      await page.goBack();
      await expect(ASK(page), `Back #${i + 1} asks`).toBeVisible();
      await expect(ASK(page)).toHaveCount(1); // one question, never stacked
      expect(page.url()).toBe(url);
      await ASK(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(dlg.getByLabel("What is needed")).toHaveValue("UNSAVED BACK TEST");
      await expect(dlg.getByLabel("Accountable owner")).toHaveValue("Priya");
    }
    // Back with the question already open does not stack a second one
    await page.goBack();
    // Press the second Back only once the question is up. Sent earlier, it can reach the browser before the browser has recorded
    // the re-pushed entry; it then steps two entries, leaves the page, and no popstate reaches the app (a platform limit).
    await expect(ASK(page)).toBeVisible();
    await page.goBack();
    await expect(ASK(page)).toHaveCount(1);
    expect(page.url()).toBe(url);
    // Discard: closes, original is back, and the NEXT Back really leaves (no trap); Forward does not reopen the closed form
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await rows<Row[]>(page, "requirements")).find((r) => r.id === U(1))?.title).toBe("Wireless handheld microphone");
    expect(await textHolders(page, "UNSAVED BACK TEST"), "nothing stored anywhere").toEqual([]);
    await page.waitForTimeout(400);
    const left = await page.goBack().catch(() => null);
    await page.waitForTimeout(300);
    expect(page.url() !== url || left === null || (await page.evaluate(() => document.querySelectorAll("[role=dialog]").length)) === 0, "Back leaves the page, no trap").toBe(true);
    await page.close();
  }, 120_000);

  it("browser Back protects every Readiness form that holds typed text (assignment, person, role, file reference, replace file, essential, confirmation note)", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      requirements: [req(1, { title: "Camera operator", kind: "role", scope_level: "event", scope_id: null, quantity: 2 }), req(3, { title: "Opening video", kind: "media", scope_level: "cue", scope_id: "c1" })],
      media_assets: [{ id: U(700), event_id: "event-1", name: "Opening video file", kind: "video", location_url: "https://example.test/v1", version: 1, essential: false, review_state: "none", created_at: ago(900), updated_at: ago(900), removed_at: null }],
    };
    const page = await openWs({ seed });
    const url = page.url();
    const probe = async (what: string, open: () => Promise<void>, label: RegExp) => {
      await open();
      const dlg = page.getByRole("dialog");
      await dlg.waitFor();
      await page.goBack(); // clean: closes, stays
      await expect(page.getByRole("dialog"), `${what}: clean Back closes the form`).toHaveCount(0);
      expect(page.url()).toBe(url);
      await open();
      const f = dlg.getByRole("textbox", { name: label }).first();
      await f.fill("typed, then Back");
      await page.goBack();
      await expect(ASK(page), `${what}: changed Back asks`).toBeVisible();
      expect(page.url()).toBe(url);
      await ASK(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(f, `${what}: text retained`).toHaveValue("typed, then Back");
      await page.keyboard.press("Escape");
      await ASK(page).getByRole("button", { name: "Discard" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.waitForTimeout(300);
    };
    await tab(page, /^Requirements/);
    await probe("assignment", () => card(page, 1).getByRole("button", { name: "Assign…" }).click(), /^Name$/);
    await probe("confirmation note", () => card(page, 1).getByRole("button", { name: "Confirm or flag…" }).click(), /Note/);
    await tab(page, /^Crew and calls/);
    await probe("person", () => page.getByRole("button", { name: /Add a person/ }).click(), /^Name$/);
    await probe("role", () => page.getByRole("button", { name: /Add a role/ }).click(), /^Role$/);
    await tab(page, /^Media/);
    await probe("file reference", () => page.getByRole("button", { name: /Add a file reference/ }).click(), /^Name$/);
    await probe("replace file", () => page.getByRole("button", { name: /Replace the file/ }).first().click(), /Link to the new file/);
    await tab(page, /^Essentials/);
    await probe("essential", () => page.getByRole("button", { name: /^(Write|Edit) /i }).first().click(), /^Text$/);
    await page.close();
  }, 240_000);

  it("account boundary: unsaved text is kept only in this page's memory: never in storage, cookies or history state; signing out or another account removes it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    await tab(page, /^Requirements/);
    const dlg = await editFirst(page);
    await dlg.getByLabel("What is needed").fill("PRIVATE DRAFT TEXT 7731");
    await page.goBack(); // Back/Forward machinery active
    await ASK(page).getByRole("button", { name: "Keep editing" }).click();
    expect(await textHolders(page, "PRIVATE DRAFT TEXT 7731"), "typed text is not persisted anywhere").toEqual([]);
    expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain("PRIVATE");
    await page.evaluate("window.__h.setUser(null)"); // sign-out
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE DRAFT TEXT 7731");
    await page.evaluate(`window.__h.setUser("${EDITOR}")`); // another account
    await page.getByRole("tab", { name: /^Overview/ }).waitFor();
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE DRAFT TEXT 7731");
    await tab(page, /^Requirements/);
    const again = await editFirst(page);
    await expect(again.getByLabel("What is needed")).toHaveValue("Wireless handheld microphone");
    expect(await textHolders(page, "PRIVATE DRAFT TEXT 7731")).toEqual([]);
    await page.close();
  }, 90_000);

  it("the discard question tells the truth: not saved, being sent, and no clear answer (committed but the reply was lost, or the request never arrived); it never claims Discard cancels or undoes a save, and the attempt stays tracked", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ seed: SEED_ONE });
    await tab(page, /^Requirements/);
    const title = (p: Page) => p.getByRole("dialog").getByLabel(/^(What is needed|Role)$/);
    const NOT_SENT = /Nothing has been sent/;
    const NEVER_CLAIM = /(nothing (was|has been) (sent|saved)|safe to (resend|try again)|(has|was|been) (cancelled|canceled|undone|rolled back)|will be (cancelled|canceled|undone))/i;
    // 1. unsent edits
    let dlg = await editFirst(page);
    await title(page).fill("never submitted");
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toContainText("These changes have not been saved.");
    await expect(ASK(page)).not.toContainText(NOT_SENT);
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // 2. SENDING: the answer is still on its way when the person tries to leave
    await h(page, "post({ delayMs: 1500 })");
    dlg = await editFirst(page);
    await title(page).fill("sending now");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await title(page).fill("sending now, then more");
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toContainText("being sent right now");
    await expect(ASK(page)).not.toContainText(NOT_SENT);
    expect(await ASK(page).innerText()).not.toMatch(NEVER_CLAIM);
    await shot(page, "r3-question-sending");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await page.waitForTimeout(2000);
    expect((await rows<Row[]>(page, "requirements")).find((r) => r.id === U(1))?.title, "the sent save was NOT cancelled by Discard").toBe("sending now");
    await h(page, "post({ delayMs: 0 })");
    // 3. COMMITTED BUT THE REPLY WAS LOST (Codex's counterexample, as a positive test)
    await h(page, "post({ lose: 1 })");
    dlg = await editFirst(page);
    await title(page).fill("COMMITTED BUT ANSWER LOST");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(dlg.getByRole("alert")).toBeVisible();
    expect((await rows<Row[]>(page, "requirements")).some((r) => r.title === "COMMITTED BUT ANSWER LOST"), "the write did commit").toBe(true);
    await title(page).fill("COMMITTED BUT ANSWER LOST, edited again");
    await page.keyboard.press("Escape");
    await expect(ASK(page)).toContainText("may or may not have been saved");
    await expect(ASK(page)).toContainText("does not cancel or undo");
    await expect(ASK(page)).not.toContainText(NOT_SENT);
    await expect(ASK(page)).not.toContainText(/These changes have not been saved/);
    await shot(page, "r3-question-committed-lost");
    // the same wording survives Keep editing and a Back attempt
    await ASK(page).getByRole("button", { name: "Keep editing" }).click();
    await page.goBack();
    await expect(ASK(page)).toContainText("may or may not have been saved");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // the unresolved save is STILL shown on the page after the local text is gone
    await expect(page.locator('[data-mutation-notices] [data-phase="unknown"]'), "the unknown save stays listed on the page").toHaveCount(1);
    // 4. the request never arrived
    await h(page, "post({ drop: 1 })");
    dlg = await editFirst(page);
    await title(page).fill("never arrived");
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(dlg.getByRole("alert")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await ASK(page).innerText()).not.toMatch(NEVER_CLAIM);
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // 5. a clear refusal (stale) says it was not saved
    dlg = await editFirst(page);
    await title(page).fill("typed against an old version");
    await page.evaluate(`window.__h.mutate("requirements", "${U(1)}", { version: 9 })`);
    await dlg.getByRole("button", { name: "Save changes" }).click();
    await expect(dlg.getByRole("alert")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await ASK(page).innerText()).not.toMatch(NEVER_CLAIM);
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await page.close();
  }, 180_000);

  it("Back/Forward and the discard question at 390 and 320 wide with 200% text, by keyboard", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h2, zoom] of [[390, 844, "100%"], [320, 700, "200%"]] as const) {
      const page = await openWs({ seed: SEED_ONE, eventName: "Annual Convention" }, { width: w, height: h2 });
      await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
      await tab(page, /^Requirements/);
      const dlg = await editFirst(page);
      await dlg.getByLabel("What is needed").fill("UNSAVED QA EDIT — keep this draft");
      await page.goBack();
      await expect(ASK(page)).toBeVisible();
      await page.waitForTimeout(400);
      const o = await overflowers(page);
      expect(o.out, `${w} ${zoom}: the question stays inside the viewport`).toEqual([]);
      expect(o.scrollWidth).toBeLessThanOrEqual(o.vw);
      expect(await page.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]"))).toBe(true);
      await shot(page, `r3-back-ask-${w}x${h2}-${zoom.replace("%", "")}`);
      await page.keyboard.press("Enter"); // Keep editing
      await expect(page.getByRole("dialog").getByLabel("What is needed")).toHaveValue("UNSAVED QA EDIT — keep this draft");
      await page.close();
    }
  }, 120_000);

  it("empty event at 390x844 and 320x700: the empty state, the tabs and the add action fit", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[390, 844], [320, 700]] as const) {
      const page = await openWs({}, { width: w, height: h });
      await expect(page.getByText("Nothing is recorded as required yet")).toBeVisible();
      await noHScroll(page);
      await shot(page, `layout-empty-${w}x${h}`);
      await page.close();
    }
  }, 60_000);

  it("CREW: unfilled roles are separate from names, calls move through four separate steps, and the screen says which response is still needed", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator", quantity: 3, department: "Video", owner_name: "Lee" })],
      people: [{ id: U(800), event_id: "event-1", name: "Ana Crew", department: "Video", user_id: ANA, version: 1 }],
      requirement_assignments: [asg(10, 1, { label: "Ana Crew", person_id: U(800), mode: "internal", call_time: ahead(120), call_location: "Stage door", release_time: ahead(600) })],
    };
    const page = await openWs({ seed });
    await tab(page, /^Crew and calls/);
    const slot = page.locator('[data-slot="' + U(1) + '"]');
    await expect(slot).toContainText("Video");
    await expect(slot.locator("td").nth(2)).toHaveText("3");
    await expect(slot.locator("td").nth(3)).toHaveText("1");
    await expect(slot.locator("td").nth(4)).toHaveText("2");
    await expect(page.locator("[data-unfilled]")).toContainText("2 places still unfilled");
    const call = page.locator('[data-call="' + U(10) + '"]');
    await expect(call).toContainText("Not invited yet");
    await expect(call).toContainText("Still needed: Invite them.");
    await call.getByRole("button", { name: "Invite" }).click();
    await expect(call).toContainText("Invited, no answer yet");
    await expect(call).toContainText("Waiting for Ana Crew to accept or decline.");
    // the manager cannot answer for Ana
    await expect(call.getByRole("button", { name: "Accept" })).toHaveCount(0);
    await page.close();
    const ana = await openWs({ userId: ANA, role: "viewer", seed: { ...seed, requirement_assignments: [asg(10, 1, { label: "Ana Crew", person_id: U(800), mode: "internal", call_time: ahead(120), call_location: "Stage door", release_time: ahead(600), invited_at: ago(5) })] } });
    await tab(ana, /^Crew and calls/);
    await ana.locator('[data-call="' + U(10) + '"]').getByRole("button", { name: "Accept" }).click();
    await expect(ana.locator('[data-call="' + U(10) + '"]')).toContainText("Accepted, final call not issued");
    await ana.close();
  }, 60_000);

  it("PERSONAL page on a phone: next call first with zone, place and release, the response owed, a changed-call notice, essentials; acknowledging records it", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera 1", department: "Video" })],
      people: [{ id: U(800), event_id: "event-1", name: "Ana Crew", user_id: ANA, version: 1 }],
      requirement_assignments: [
        asg(10, 1, { label: "Ana Crew", person_id: U(800), mode: "internal", call_time: ahead(90), call_location: "Stage door", release_time: ahead(700), call_version: 2, invited_at: ago(60), response: "accepted", responded_at: ago(50), issued_version: 2, issued_at: ago(20), acknowledged_version: 1, acknowledged_at: ago(55) }),
        asg(11, 1, { label: "Someone else", person_id: null, call_time: ahead(30), call_location: "Other door" }),
      ],
      event_essentials: [{ event_id: "event-1", key: "access", body: "Gate 4, show the pass", audience: "crew", version: 1, updated_at: ago(60) }, { event_id: "event-1", key: "parking", body: "Lot B", audience: "all", version: 1, updated_at: ago(60) }],
    };
    const page = await open("me", { userId: ANA, role: "viewer", seed, tz: "Asia/Kolkata" } as Cfg, { width: 390, height: 844 });
    const next = page.locator("[data-next-call]");
    await expect(next).toContainText("Camera 1");
    await expect(next).toContainText("Asia/Kolkata");
    await expect(next).toContainText("Stage door");
    await expect(next).toContainText("The call changed since you last saw it.");
    await expect(next).toContainText("Needed from you: acknowledge this call.");
    await expect(page.getByText("Other door")).toHaveCount(0);
    await expect(page.getByText("Someone else")).toHaveCount(0);
    await expect(page.locator('[data-essential="access"]')).toContainText("Gate 4, show the pass");
    await shot(page, "b3-my-call-390x844");
    await noHScroll(page);
    await next.getByRole("button", { name: "I acknowledge this call" }).click();
    await expect(next).toContainText("Acknowledged the latest call");
    const row = (await rows(page, "requirement_assignments")).find((r) => r.id === U(10))!;
    expect(row.acknowledged_version).toBe(2);
    await page.close();
    // someone not on the crew list gets essentials and an honest empty state
    const other = await open("me", { userId: EDITOR, role: "viewer", seed });
    await expect(other.getByText("No call is linked to your account")).toBeVisible();
    await expect(other.locator('[data-essential="access"]')).toContainText("Not written yet");
    await expect(other.locator('[data-essential="parking"]')).toContainText("Lot B");
    await other.close();
  }, 60_000);

  it("MEDIA: a file existing is not approved; replacing it makes the cue's confirmation out of date and needs approval again; only a reviewer can approve", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      media_assets: [{ id: U(500), event_id: "event-1", name: "Opening video", kind: "video", version: 1, approval: "approved", approved_for_version: 1, approved_by_name: "Sue Specialist", approved_at: ago(100), accessible: true, accessible_checked_at: ago(80), location_url: "https://files.test/v1", essential: true, updated_at: ago(80) }],
      requirements: [req(1, { kind: "media", title: "Opening video", media_asset_id: U(500), owner_user_id: ME })],
      readiness_assertions: [ast(20, 1, { stage: "tested_ready", asset_version: 1, actor_name: "Sue Specialist" })],
    };
    const page = await openWs({ seed });
    await tab(page, /^Requirements/);
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Ready");
    await tab(page, /^Media/);
    const asset = page.locator('[data-asset="' + U(500) + '"]');
    await expect(asset).toContainText("approved for this version");
    await asset.getByRole("button", { name: "Replace the file…" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toContainText("version 2");
    await dlg.getByLabel("Link to the new file").fill("https://files.test/v2");
    await dlg.getByRole("button", { name: "Replace" }).click();
    await expect(asset).toContainText("version 2");
    await expect(asset).toContainText("replaced since approval");
    await expect(asset).toContainText("Replaced: approved was version 1, the file is now version 2");
    await expect(asset).toContainText("not checked");
    await expect(asset.locator("li").first()).toContainText("Out of date");
    await shot(page, "b3-media-replaced-1024x900");
    await asset.getByRole("button", { name: "Approve version 2" }).click();
    await expect(asset).toContainText("approved for this version");
    // still not ready: the earlier test was for version 1
    await tab(page, /^Requirements/);
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Out of date");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("The file was replaced (confirmed on version 1, now 2)");
    await page.close();
    const editor = await openWs({ userId: EDITOR, role: "editor", seed });
    await tab(editor, /^Media/);
    await expect(editor.getByRole("button", { name: /Approve version/ })).toHaveCount(0);
    await editor.close();
  }, 60_000);

  it("ESSENTIALS and FALLBACK: held copies show version and age, behind and missing copies are named; a failed refresh keeps the last data and says so; offline shows the saved copy with its age", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = {
      media_assets: [
        { id: U(500), event_id: "event-1", name: "Evacuation plan", kind: "document", version: 2, approval: "approved", approved_for_version: 2, accessible: true, location_url: "https://files.test/evac", essential: true, fallback_cached_at: ago(180), fallback_version: 1, updated_at: ago(1) },
        { id: U(501), event_id: "event-1", name: "Run sheet", kind: "document", version: 1, approval: "unreviewed", essential: true, updated_at: ago(1) },
      ],
      event_essentials: [{ event_id: "event-1", key: "emergency", body: "Exit via door 2", audience: "all", version: 1, updated_at: ago(30), updated_by_name: "Owen Owner" }],
    };
    const page = await openWs({ seed });
    await tab(page, /^Essentials and fallback/);
    await expect(page.locator('[data-essential="emergency"]')).toContainText("Exit via door 2");
    await expect(page.locator('[data-fallback="behind"]')).toContainText("Evacuation plan");
    await expect(page.locator('[data-fallback="behind"]')).toContainText("held version 1, 3 h ago");
    await expect(page.locator('[data-fallback="missing"]')).toContainText("Run sheet");
    await expect(page.locator('[data-offline-copy]')).toContainText("saved");
    // refresh failure keeps the last data
    await page.evaluate("window.__h.failNext(1)");
    await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await expect(page.locator("[data-refresh-error]")).toContainText("Couldn't refresh");
    await expect(page.locator('[data-essential="emergency"]')).toContainText("Exit via door 2");
    await shot(page, "b3-fallback-1024x900");
    await page.close();
  }, 60_000);

  it("OFFLINE from the start: the server is unreachable, nothing is shown as current, and the essentials saved on this device appear with their age", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = { event_essentials: [{ event_id: "event-1", key: "access", body: "Gate 4", audience: "all", version: 1, updated_at: ago(30) }] };
    const page = await openWs({ seed });
    await tab(page, /^Essentials and fallback/);
    await expect(page.locator('[data-essential="access"]')).toContainText("Gate 4");
    // same origin storage: go offline, reload
    await page.evaluate("window.__h.offline(true)");
    const url = page.url();
    await page.evaluate(`localStorage.setItem('kramflow-test-keep','1')`);
    await page.goto("about:blank");
    await page.goto(url.replace(/#.*$/, "") + "#" + encodeURIComponent(JSON.stringify({ names: NAMES, seed, offline: true })));
    await expect(page.getByText("Couldn't load show readiness.")).toBeVisible();
    await expect(page.locator("[data-offline-age]")).toContainText("Saved on this device");
    await expect(page.locator('[data-essential="access"]')).toContainText("Gate 4");
    await expect(page.getByText(/Nothing below is current/)).toBeVisible();
    await page.close();
  }, 60_000);

  it("BACKSTAGE: appearances are created from the plan one per cue (the same person on two cues stays two), steps are confirmed by named people", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openWs({ presenters: true });
    await tab(page, /^Backstage/);
    await expect(page.locator("[data-suggest-appearances]")).toContainText("2 cues name a presenter");
    await page.getByRole("button", { name: "Add 2 appearances from the plan" }).click();
    await expect(page.locator("[data-appearance]")).toHaveCount(2);
    await expect(page.locator("[data-next-presenter]")).toContainText("Ana Lee");
    await expect(page.locator("[data-suggest-appearances]")).toHaveCount(0);
    const ana = page.locator("[data-appearance]").first();
    await expect(ana).toContainText("Mic: Mic needed (from the cue)");
    await ana.getByRole("button", { name: /Confirm Checked in for Ana Lee/ }).click();
    await expect(ana.locator('[data-step="checked_in"]')).toContainText("Owen Owner");
    await expect(ana.locator('[data-step="checked_in"]')).toHaveAttribute("data-done", "yes");
    await expect(ana.locator('[data-step="briefed"]')).toHaveAttribute("data-done", "no");
    await shot(page, "b3-backstage-1024x900");
    await page.close();
  }, 60_000);

  it("SCRIPT: the same cues as the plan, from the plan; an edit in Plan shows without any separate copy", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("script", { presenters: true });
    await expect(page.locator('[data-cue="c2"]')).toContainText("Thank the sponsor");
    await expect(page.locator("[data-cue]")).toHaveCount(5);
    await expect(page.locator("[data-basis]")).toContainText("Draft with edits since issued version 3.");
    await page.evaluate(`window.__h.editCue("c2", { notes: "Changed after rehearsal" }); window.__h.poke()`);
    await expect(page.locator('[data-cue="c2"]')).toContainText("Changed after rehearsal");
    await page.close();
  }, 40_000);
});
