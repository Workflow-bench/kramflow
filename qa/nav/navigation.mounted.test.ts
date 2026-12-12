// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// Navigation cleanup: the REAL shared header (event switcher, event navigation with More and the compact form, Account, clock,
// connection), the real shared event summary and the real preference storage, in Chromium. Router, account source and the two event reads
// are scripted stand-ins (fixture.ts). No server, database, account or provider. Skipped, loudly, where Chromium cannot launch.
const SHOTS = process.env.NAV_SHOTS_DIR ?? "";
STUBS["next/navigation"] = `import {useSyncExternalStore} from 'react';const ls=new Set();export const useRouter=()=>({push(p){(window.__pushed=window.__pushed||[]).push(p)},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>window.__path||'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `import {useSyncExternalStore} from 'react';
const store=window.__authStore=window.__authStore||{ls:new Set(),user:undefined,calls:0};
const sub=(f)=>(store.ls.add(f),()=>store.ls.delete(f));
export const useAuth=()=>{const u=useSyncExternalStore(sub,()=>store.user,()=>store.user);const cfg=window.__cfg;const user=u===undefined?(cfg.user===undefined?{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'}:cfg.user):u;
return {status:'unlocked',identity:user,lock:async()=>{store.calls++;if(cfg.signOut==='hang')await new Promise(()=>{});if(cfg.signOut==='fail')return false;return true;}};};
window.__setAuthUser=(u)=>{store.user=u;store.ls.forEach(f=>f());};
export const AuthProvider=({children})=>children;`;

let prepared: Prepared;
let preparedPalette: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
let dirPalette = "";
beforeAll(async () => {
  prepared = await prepare("../nav/entry-header.tsx", path.join(__dirname, "fixture.ts"));
  ({ browser, skipReason, dir } = prepared);
  preparedPalette = await prepare("../nav/entry-palette.tsx", path.join(__dirname, "fixture.ts"));
  dirPalette = preparedPalette.dir;
}, 120_000);
afterAll(async () => { await prepared?.close(); await preparedPalette?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Cfg = Record<string, unknown>;
async function open(cfg: Cfg = {}, size = { width: 1280, height: 720 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[nav pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await page.locator("[data-shell-header]").waitFor();
  await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
  return page;
}
const setPath = async (page: Page, p: string) => { await page.evaluate((x) => (window as any).__setPath(x), p); await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor(); }; // eslint-disable-line @typescript-eslint/no-explicit-any
const barLabels = (page: Page) => page.locator('nav[aria-label="Event navigation"] [data-nav-bar] a:visible').allInnerTexts();
const current = (page: Page) => page.locator('[aria-current="page"]').allInnerTexts();
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

describe("navigation header, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[navigation mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("a fresh account sees exactly Plan, Run, Displays, Settings plus More and the persistent Remote; every other tool is in More", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    await page.getByRole("button", { name: /More/ }).click();
    const items = await page.locator('[data-nav-trigger="more"]').evaluate((b) => {
      const pop = document.getElementById(b.getAttribute("aria-controls")!)!;
      return [...pop.querySelectorAll("a")].map((a) => a.textContent!.trim());
    });
    // Remote moved OUT of More (it is always beside the group now), so it is no longer listed here; it is asserted directly below.
    expect(items).toEqual(["Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help"]);
    await expect(page.locator('nav[aria-label="Event navigation"] [data-nav-persistent="remote"] a')).toBeVisible();
    await shot(page, "default-1280-more-open");
    await page.close();
  });

  const ROUTES: [string, string, boolean][] = [
    ["/e/event-1/operator/cue-sheet", "Plan", true], ["/e/event-1/operator/cue-sheet/issues", "Plan", true], ["/e/event-1/operator", "Run", true],
    ["/e/event-1/displays", "Displays", true], ["/e/event-1/broadcast", "Displays", true], ["/e/event-1/settings", "Settings", true],
    ["/e/event-1/brief", "Brief", false], ["/e/event-1/reports", "Reports", false], ["/e/event-1/help", "Help", false], ["/e/event-1/script", "Script", false],
    ["/e/event-1/me", "My call", false], ["/e/event-1/lens", "Departments", false], ["/e/event-1/readiness", "Readiness", false], ["/e/event-1/readiness/call-sheet", "Readiness", false],
    ["/e/event-1/records", "Coordinate", false],
  ];
  it("every route selects its own destination; a tool that is not pinned is identified on More and by its own link, never faked as Plan or Run", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    for (const [p, label, pinned] of ROUTES) {
      await setPath(page, p);
      if (pinned) {
        expect(await current(page), p).toEqual([label]);
      } else {
        expect(await current(page), `${p} closed`).toEqual([]); // no other link is fake-selected
        const more = page.locator('[data-nav-trigger="more"]');
        await expect(more).toHaveAttribute("data-current-tool", /.+/);
        await expect(more).toContainText("More");
        expect(await more.innerText()).toContain("More");
        expect(await more.evaluate((b) => b.textContent)).toContain(`current tool ${label}`);
        await more.click();
        expect(await current(page), `${p} open`).toEqual([label]); // the true link, exactly one
        await page.keyboard.press("Escape");
      }
    }
    await setPath(page, "/e/event-1/surprise");
    expect(await current(page)).toEqual([]);
    await expect(page.locator('[data-nav-trigger="more"]')).not.toHaveAttribute("data-current-tool", /.+/);
    await setPath(page, "/e/event-1/operator/cue-sheet?session=s2#row-4");
    expect(await current(page)).toEqual(["Plan"]);
    await page.close();
  }, 30_000);

  it("links carry the real event id and Remote opens a separate tab, disclosed in words", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const hrefs = await page.locator('nav[aria-label="Event navigation"] [data-nav-bar] a').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute("href")));
    expect(hrefs).toEqual(["/e/event-1/operator/cue-sheet", "/e/event-1/operator", "/e/event-1/displays", "/e/event-1/settings"]);
    // Remote is now directly in the navigation (no More click needed first).
    const remote = page.getByRole("link", { name: /Remote/ });
    await expect(remote).toHaveAttribute("href", "/e/event-1/remote");
    await expect(remote).toHaveAttribute("target", "_blank");
    await expect(remote).toHaveAttribute("rel", /noopener/);
    expect(await remote.innerText()).toContain("Remote");
    await expect(remote).toContainText("opens in a new tab");
    await page.close();
  });

  const WIDTHS: [number, number][] = [[320, 700], [390, 844], [767, 800], [768, 800], [834, 600], [1023, 800], [1024, 600], [1280, 720], [1440, 900], [1920, 1080]];
  it("every width keeps every destination reachable, with no page overflow, and reports real viewport and header measurements", async (ctx) => {
    if (SKIP(ctx)) return;
    const rows: Record<string, unknown>[] = [];
    for (const rich of [false, true]) {
      for (const [w, h] of WIDTHS) {
        const page = await open({ rich, longSession: rich ? "Day 1 · Opening plenary and welcome" : undefined, eventName: "The Annual International Conference on Wonderful Event Operations 2026" }, { width: w, height: h });
        const m = await page.evaluate(() => ({ iw: window.innerWidth, ih: window.innerHeight, sw: document.documentElement.scrollWidth, hh: document.querySelector("[data-shell-header]")!.getBoundingClientRect().height, mode: document.querySelector("[data-nav-mode]")!.getAttribute("data-nav-mode") }));
        expect(m.iw).toBe(w);
        expect(m.ih).toBe(h);
        expect(m.sw, `${w}x${h} rich=${rich}`).toBeLessThanOrEqual(w);
        const barNames = (await barLabels(page)).map((t) => t.trim());
        await shot(page, `width-${w}x${h}-${rich ? "rich" : "plain"}`);
        await page.locator("[data-nav-trigger]").click();
        const inPopup = await page.locator("[data-nav-trigger]").evaluate((b) => [...document.getElementById(b.getAttribute("aria-controls")!)!.querySelectorAll("a")].map((a) => a.textContent!.replace("(opens in a new tab)", "").trim()));
        const persistentNames = (await page.locator('nav[aria-label="Event navigation"] [data-nav-persistent] a:visible').allInnerTexts()).map((t) => t.replace("(opens in a new tab)", "").trim());
        expect(persistentNames, `${w}: Remote directly visible`).toEqual(["Remote"]);
        expect(inPopup, `${w}: Remote not duplicated in the menu`).not.toContain("Remote");
        const all = new Set([...barNames, ...inPopup, ...persistentNames]);
        for (const name of ["Plan", "Run", "Displays", "Settings", "Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help", "Remote"]) expect(all.has(name), `${w}: ${name}`).toBe(true);
        const rect = await page.locator("[data-nav-trigger]").evaluate((b) => { const r = document.getElementById(b.getAttribute("aria-controls")!)!.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
        expect(rect.l, `${w} popup left`).toBeGreaterThanOrEqual(7.5);
        expect(rect.r, `${w} popup right`).toBeLessThanOrEqual(w - 7.5);
        expect(rect.b, `${w} popup bottom`).toBeLessThanOrEqual(h + 0.5);
        rows.push({ rich, viewport: `${m.iw}x${m.ih}`, headerHeight: Math.round(m.hh * 100) / 100, navMode: m.mode, barLinks: barNames.length, popupRect: rect });
        await page.close();
      }
    }
    if (SHOTS) (await import("node:fs")).writeFileSync(path.join(SHOTS, "header-measurements.json"), JSON.stringify(rows, null, 2));
    const at = (rich: boolean, v: string) => (rows.find((r) => r.rich === rich && r.viewport === v)!.headerHeight as number);
    expect(at(false, "1440x900")).toBeLessThanOrEqual(96);
    expect(at(true, "1440x900")).toBeLessThanOrEqual(112);
    expect(at(true, "1024x600")).toBeLessThanOrEqual(112);
    expect(at(true, "1280x720")).toBeLessThanOrEqual(112);
  }, 120_000);

  const focusName = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e ? e.getAttribute("aria-label") || e.textContent?.trim().replace(/\s+/g, " ") || e.tagName : ""; });

  it("real keyboard: skip link reaches the workspace without touching the URL; Tab order is context, navigation, then Account", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const hash = await page.evaluate(() => location.hash);
    await page.keyboard.press("Tab");
    expect(await focusName(page)).toBe("Skip to workspace");
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).position)).toBe("absolute"); // visible when focused
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => document.activeElement!.tagName)).toBe("MAIN");
    expect(await page.evaluate(() => location.hash)).toBe(hash);
    // Tab order through the header from the top
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) { await page.keyboard.press("Tab"); const n = await focusName(page); seen.push(n); if (n === "First control") break; }
    // Remote is now a direct link right after the group (it used to be reachable only inside More).
    expect(seen).toEqual(["Skip to workspace", "All events", "Event: Spring Gala. Switch event", "Plan", "Run", "Displays", "Settings", "More", "Remote(opens in a new tab)", "Account: Ada Operator", "First control"]);
    expect(new Set(seen).size).toBe(seen.length); // no duplicate focus stops
    await page.close();
  });

  it("More: Enter opens a disclosure of links (not an ARIA menu), Tab enters it, Escape closes and restores focus; click outside closes", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const more = page.locator('[data-nav-trigger="more"]');
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    expect(await page.locator("[role=menu], [role=menuitem], [role=tablist], [role=tab]").count()).toBe(0);
    await page.keyboard.press("Tab");
    expect(await focusName(page)).toMatch(/^Readiness/);
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    expect(await focusName(page)).toBe("More");
    await more.click();
    await page.mouse.click(5, 400);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.press("Space");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await page.close();
  });

  it("a mode change while More is open (resize) keeps the menu on screen and Escape still returns focus", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, { width: 1280, height: 720 });
    const trigger = page.locator("[data-nav-trigger]");
    await trigger.click();
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(page.locator('[data-nav-trigger="compact"]')).toBeVisible();
    await expect(page.locator('[data-nav-trigger="compact"]')).toHaveAttribute("aria-expanded", "true");
    const rect = () => page.locator("[data-nav-trigger]").evaluate((b) => { const x = document.getElementById(b.getAttribute("aria-controls")!)!.getBoundingClientRect(); return { l: x.left, r: x.right }; });
    await expect.poll(async () => (await rect()).l).toBeGreaterThanOrEqual(7.5); // the placement settles after the layout changes
    expect((await rect()).r).toBeLessThanOrEqual(312.5);
    await page.locator("[data-nav-trigger]").focus();
    await page.keyboard.press("Escape");
    expect(await focusName(page)).toMatch(/^Navigate/);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('[data-nav-trigger="more"]')).toBeVisible();
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    await page.close();
  });

  it("every popup stays inside the viewport at 320 and 390: navigation, Account and the event switcher; their focus targets are on screen", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[320, 700], [390, 844]] as const) {
      const page = await open({ eventName: "The Annual International Conference on Wonderful Event Operations 2026" }, { width: w, height: h });
      const popups: [string, () => Promise<void>][] = [
        ["navigation", async () => { await page.locator("[data-nav-trigger]").click(); }],
        ["account", async () => { await page.locator("[data-account-trigger]").click(); }],
        ["events", async () => { await page.locator("[data-event-trigger]").click(); await page.getByRole("menuitem").first().waitFor(); }],
      ];
      for (const [name, openIt] of popups) {
        await openIt();
        const m = await page.evaluate(() => {
          const pop = (document.querySelector('[role="menu"]') ?? [...document.querySelectorAll("[id]")].find((e) => e.id.startsWith("_r_") && e.getBoundingClientRect().width > 0)) as HTMLElement;
          const r = pop.getBoundingClientRect();
          const f = document.activeElement?.getBoundingClientRect();
          return { l: r.left, r: r.right, t: r.top, b: r.bottom, sw: document.documentElement.scrollWidth, fl: f?.left ?? 0, fr: f?.right ?? 0 };
        });
        expect(m.l, `${name} ${w} left`).toBeGreaterThanOrEqual(7.5);
        expect(m.r, `${name} ${w} right`).toBeLessThanOrEqual(w - 7.5);
        expect(m.b, `${name} ${w} bottom`).toBeLessThanOrEqual(h);
        expect(m.sw).toBeLessThanOrEqual(w);
        expect(m.fl).toBeGreaterThanOrEqual(0);
        expect(m.fr).toBeLessThanOrEqual(w);
        if (name === "account") await shot(page, `account-open-${w}`);
        await page.keyboard.press("Escape");
        await page.mouse.click(w / 2, h - 5);
      }
      await page.close();
    }
  });

  it("touch targets: the shared Button policy gives every header control 44px on a coarse pointer, with no invisible hit-region tricks; rows in the menus are at least 44px", async (ctx) => {
    if (SKIP(ctx)) return;
    const SEL = [["link", '[data-nav-id="run"]'], ["more", '[data-nav-trigger="more"]'], ["account", "[data-account-trigger]"], ["event", "[data-event-trigger]"], ["all-events", 'a[aria-label="All events"]']] as const;
    const probe = (page: Page) => page.evaluate((sels) => {
      const out: Record<string, { h: number; w: number; after: string }> = {};
      for (const [k, sel] of sels) {
        const el = document.querySelector(sel) as HTMLElement; const r = el.getBoundingClientRect();
        out[k] = { h: Math.round(r.height), w: Math.round(r.width), after: getComputedStyle(el, "::after").content };
      }
      return out;
    }, SEL as unknown as [string, string][]);
    // A fine pointer (mouse): the established compact 32px sizes. Coarse (touch): the shared floor of 44px. Never an ::after expansion.
    const fine = await open({}, { width: 1280, height: 900 });
    for (const [k, v] of Object.entries(await probe(fine))) { expect(v.h, `${k} fine`).toBe(32); expect(v.after, `${k} has no ::after hit region`).toMatch(/none|normal/); }
    await fine.close();
    const ctxT = await browser!.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: true });
    const touch = await ctxT.newPage();
    await touch.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa" }))}`);
    await touch.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
    for (const [k, v] of Object.entries(await probe(touch))) expect(v.h, `${k} coarse`).toBeGreaterThanOrEqual(44);
    // Neighbouring links never overlap, because the target is the box itself.
    const boxes = await touch.locator("nav[aria-label='Event navigation'] a:visible, [data-nav-trigger]").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }));
    for (let i = 1; i < boxes.length; i++) expect(boxes[i][0], "adjacent targets do not overlap").toBeGreaterThanOrEqual(boxes[i - 1][1] - 0.5);
    await touch.locator('[data-nav-trigger="more"]').click();
    const rows = await touch.locator('[data-nav-trigger="more"]').evaluate((b) => [...document.getElementById(b.getAttribute("aria-controls")!)!.querySelectorAll("a")].map((a) => Math.round(a.getBoundingClientRect().height)));
    for (const r of rows) expect(r).toBeGreaterThanOrEqual(44);
    await ctxT.close();
  });

  // F1: the current destination is NAMED, visibly, in every mode below md (where the page heading is screen-reader-only) and at md and up
  // (where the quiet heading is shown). "Visible" means rendered text a sighted person can read: sr-only (1px clip), display:none and
  // visibility:hidden text is excluded, so a title attribute or a screen-reader phrase cannot satisfy it.
  const visibleText = (page: Page, sel: string) => page.evaluate((s) => {
    const root = document.querySelector(s)!;
    const out: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.textContent ?? "").trim();
      if (!t) continue;
      let hidden = false;
      for (let e = n.parentElement; e && e !== root.parentElement; e = e.parentElement) {
        const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
        if (cs.display === "contents") continue; // a layout-less wrapper has no box of its own
        if (cs.display === "none" || cs.visibility === "hidden" || (r.width <= 1 && r.height <= 1)) { hidden = true; break; }
      }
      if (hidden) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      const b = rg.getBoundingClientRect();
      if (b.width > 2 && b.height > 2) out.push(t);
    }
    return out.join(" ");
  }, sel);
  it("F1: the current tool is named visibly below md and at md and up, pinned or not, in bar and compact modes", async (ctx) => {
    if (SKIP(ctx)) return;
    const TOOLS: [string, string, string][] = [["brief", "/e/event-1/brief", "Brief"], ["reports", "/e/event-1/reports", "Reports"], ["help", "/e/event-1/help", "Help"]];
    for (const [id, p, label] of TOOLS) {
      for (const pinned of [false, true]) {
        for (const [w, h] of [[320, 700], [390, 844], [600, 800], [640, 800], [767, 800], [768, 800]] as const) {
          const stored = pinned ? { "kf.nav.v1.user-aaaa": JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", id, "settings"] }) } : undefined;
          const page = await open({ path: p, stored, title: label }, { width: w, height: h });
          const tag = `${label} ${pinned ? "pinned" : "unpinned"} @${w}`;
          const mode = await page.locator("[data-nav-mode]").getAttribute("data-nav-mode");
          const navText = await visibleText(page, "nav[aria-label='Event navigation']");
          if (w < 768) expect(navText, `${tag}: the navigation itself names the current tool (${mode})`).toContain(label);
          const headerText = await visibleText(page, "[data-shell-header]");
          expect(headerText, `${tag}: the header names the current tool`).toContain(label);
          // No fake parent: Plan and Run are never the selected link on these routes.
          expect(await current(page), tag).not.toContain("Plan");
          expect(await current(page), tag).not.toContain("Run");
          // Names are not allowed to push the page wider.
          expect(await page.evaluate(() => document.documentElement.scrollWidth), tag).toBeLessThanOrEqual(w);
          await page.close();
        }
      }
    }
  }, 180_000);

  it("capture: header with the current tool, Brief unpinned and pinned, at the F1 widths (screenshots only, no assertions)", async (ctx) => {
    if (SKIP(ctx) || !SHOTS) return;
    for (const pinned of [false, true]) {
      for (const [w, h] of [[320, 700], [390, 844], [600, 800], [640, 800], [767, 800], [768, 800]] as const) {
        const stored = pinned ? { "kf.nav.v1.user-aaaa": JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "brief", "settings"] }) } : undefined;
        const page = await open({ path: "/e/event-1/brief", stored, title: "Brief" }, { width: w, height: h });
        await shot(page, `f1-brief-${pinned ? "pinned" : "unpinned"}-${w}`);
        await page.close();
      }
    }
  }, 120_000);

  it("F1: when the name sits beside More the open menu, focus and Escape still work and the group does not overflow its cell", async (ctx) => {
    if (SKIP(ctx)) return;
    // 767px, not 740px: Remote's width is now reserved beside the group, so below md the grouped bar (and with it the "More · Brief"
    // name this test is about) needs a slightly wider cell; at 740px the same header is the compact "Navigate: Brief" form. Still below md.
    const page = await open({ path: "/e/event-1/brief", title: "Brief" }, { width: 767, height: 800 });
    await expect(page.locator('[data-nav-trigger="more"]')).toHaveAttribute("data-current-tool", "brief");
    expect(await visibleText(page, '[data-nav-trigger="more"]')).toMatch(/More\s*·\s*Brief/);
    const fits = await page.evaluate(() => { const c = document.querySelector("[data-nav-mode]")!.getBoundingClientRect(); const n = document.querySelector("nav[aria-label='Event navigation']")!.getBoundingClientRect(); return n.right <= c.right + 0.5 && n.left >= c.left - 0.5; });
    expect(fits).toBe(true);
    await page.locator('[data-nav-trigger="more"]').click();
    await expect(page.getByRole("link", { name: /Brief/ }).first()).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-nav-trigger"))).toBe("more");
    // At md and up the desktop geometry is untouched: More is not widened by the name (the quiet heading names the tool there).
    const wide = await open({ path: "/e/event-1/brief", title: "Brief" }, { width: 1280, height: 720 });
    expect(await visibleText(wide, '[data-nav-trigger="more"]')).toBe("More");
    expect(await visibleText(wide, "[data-shell-title]")).toBe("Brief");
    await wide.close();
    await page.close();
  }, 60_000);

  it("state gallery: selected, hover, keyboard focus, More-active, open More and open Account are distinct and use the shared Button states", async (ctx) => {
    if (SKIP(ctx)) return;
    const clip = { x: 0, y: 0, width: 1280, height: 330 };
    const snap = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, `state-${name}.png`), clip }); } };
    const page = await open({}, { width: 1280, height: 720 });
    const css = (sel: string) => page.locator(sel).evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, color: c.color, ring: c.boxShadow, radius: c.borderRadius }; });
    await setPath(page, "/e/event-1/operator");
    const run = await css('[data-nav-id="run"]');
    const plan = await css('[data-nav-id="plan"]');
    // Selected is the shared primary fill (cream, dark text); the others are the ghost treatment (no fill). One selection treatment only: no inset shadow.
    expect(run.bg).not.toBe(plan.bg);
    expect(plan.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(run.ring).not.toMatch(/inset/);
    await snap(page, "selected-run");
    await page.locator('[data-nav-id="displays"]').hover();
    await page.waitForTimeout(200);
    const hover = await css('[data-nav-id="displays"]');
    expect(hover.bg).not.toBe(plan.bg);
    expect(hover.bg).not.toBe(run.bg); // hover is not mistaken for selected
    await snap(page, "hover-displays");
    await page.mouse.move(700, 600);
    await page.locator('[data-nav-id="plan"]').focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const focus = await css('[data-nav-id="plan"]');
    expect(focus.ring, "keyboard focus draws a ring").not.toBe("none");
    expect(focus.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/); // focus is a ring, not a fill: distinct from selection
    await snap(page, "focus-plan");
    await setPath(page, "/e/event-1/brief");
    await expect(page.locator('[data-nav-trigger="more"]')).toHaveAttribute("data-current-tool", "brief");
    const more = await css('[data-nav-trigger="more"]');
    expect(more.bg).toBe(run.bg); // More carries the same selected treatment when the current tool is inside it
    await snap(page, "more-active-brief");
    await page.locator('[data-nav-trigger="more"]').click();
    await snap(page, "more-open-brief");
    await page.keyboard.press("Escape");
    await page.locator("[data-account-trigger]").click();
    await snap(page, "account-open");
    await page.close();
  });

  it("Account: real name, email and the role in THIS event, no dead link, and Sign out is separate", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ role: "editor" });
    await page.locator("[data-account-trigger]").click();
    await expect(page.locator("[data-account-name]")).toHaveText("Ada Operator");
    await expect(page.locator("[data-account-email]")).toHaveText("ada@example.com");
    await expect(page.locator("[data-account-role]")).toHaveText("Editor");
    expect(await page.getByText("Your role in this event").count()).toBe(1);
    expect(await page.getByText("Manage account").count()).toBe(0);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/token|eyJ/i);
    await page.close();
    const anon = await open({ user: null });
    await anon.locator("[data-account-trigger]").click();
    await expect(anon.getByText("Account details are not loaded yet.")).toBeVisible();
    await expect(anon.locator("[data-account-trigger]")).toHaveAttribute("aria-label", "Account");
    await anon.close();
  });

  it("Account switch: B never sees A's name or A's navigation choices", async (ctx) => {
    if (SKIP(ctx)) return;
    const A = "user-aaaa", B = "user-bbbb";
    const page = await open({ uid: A, stored: { [`kf.nav.v1.${A}`]: JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "brief", "settings"] }) } });
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Brief", "Settings"]);
    await page.evaluate((b) => { (window as any).__setUser(b); (window as any).__setAuthUser({ id: b, email: "bo@example.com", name: "Bo Other" }); }, B); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    await page.locator("[data-account-trigger]").click();
    await expect(page.locator("[data-account-name]")).toHaveText("Bo Other");
    expect(await page.locator("body").innerText()).not.toContain("Ada Operator");
    await page.evaluate(() => { (window as any).__setUser(null); (window as any).__setAuthUser(null); }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]); // unknown identity: defaults
    await page.close();
  });

  it("sign out: the original confirmed flow, single-flight while pending, honest on failure, no extra confirmation", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ signOut: "hang" });
    await page.locator("[data-account-trigger]").click();
    const btn = page.getByRole("button", { name: /Sign out/ });
    await btn.click();
    await expect(page.getByRole("button", { name: /Signing out/ })).toBeDisabled();
    await page.getByRole("button", { name: /Signing out/ }).click({ force: true }).catch(() => {});
    expect(await page.evaluate(() => (window as any).__authStore.calls)).toBe(1); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.close();
    const fail = await open({ signOut: "fail" });
    await fail.locator("[data-account-trigger]").click();
    await fail.getByRole("button", { name: "Sign out" }).click();
    await expect(fail.getByRole("alert")).toContainText("still signed in");
    await expect(fail.getByRole("button", { name: "Sign out" })).toBeEnabled(); // can try again
    expect(await fail.evaluate(() => (window as any).__authStore.calls)).toBe(1); // eslint-disable-line @typescript-eslint/no-explicit-any
    await fail.close();
  });

  it("event identity: read once, no ellipsis flash across route changes, readable retryable failure, no stale name, distinguishing metadata", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const trig = page.locator("[data-event-trigger]");
    await expect(trig).toContainText("Spring Gala");
    for (const p of ["/e/event-1/brief", "/e/event-1/operator", "/e/event-1/settings"]) {
      await setPath(page, p);
      expect(await trig.innerText(), p).toContain("Spring Gala"); // the remounted header already has the name: no "…" frame
    }
    expect(await page.evaluate(() => (window as any).__navCalls().filter((c: string) => c === "/api/events/event-1").length)).toBe(1); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await page.evaluate(() => (window as any).__navCalls().filter((c: string) => c === "/api/events").length)).toBe(0); // eslint-disable-line @typescript-eslint/no-explicit-any -- the list is not read until the switcher opens
    await trig.click();
    await page.getByRole("menuitem", { name: /Annex/ }).waitFor();
    const items = await page.getByRole("menuitem").allInnerTexts();
    expect(items.join("|")).toContain("Untitled Event\nDec 1, 2026 · Annex");
    expect(items.join("|")).toContain("Untitled Event\nCreated Oct 2, 2026");
    await page.keyboard.press("Escape");
    expect(await focusName(page)).toMatch(/^Event: Spring Gala/); // Escape restores focus to the trigger
    await trig.click(); await page.keyboard.press("Escape"); await trig.click();
    expect(await page.evaluate(() => (window as any).__navCalls().filter((c: string) => c === "/api/events").length)).toBe(1); // eslint-disable-line @typescript-eslint/no-explicit-any -- opened three times, read once
    await page.close();

    const bad = await open({ eventMode: "error" });
    await expect(bad.locator("[data-event-trigger]")).toContainText("Event name unavailable");
    expect(await bad.locator("body").innerText()).not.toContain("…");
    await bad.evaluate(() => (window as any).__resetEventMode("ok")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await bad.getByRole("button", { name: "Retry loading the event name" }).click();
    await expect(bad.locator("[data-event-trigger]")).toContainText("Spring Gala");
    await bad.close();

    const wrong = await open({ eventMode: "wrong-id" });
    await expect(wrong.locator("[data-event-trigger]")).toContainText("Event name unavailable"); // a different event's record is never shown as this event's name
    await wrong.close();

    const slow = await open({ eventMode: "hang" });
    await expect(slow.locator("[data-event-trigger]")).toContainText("Loading event");
    await slow.close();
  });

  it("clock: formats in the event's zone and 12/24-hour choice, names a zone, and never re-measures the navigation each second", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ tz: "Asia/Tokyo", fmt: "24h" });
    const clock = page.locator("[data-shell-clock]");
    await expect(clock).toHaveText(/^\d{2}:\d{2}:\d{2}\s*(JST|GMT\+9)$/); // Intl names the zone JST or GMT+9 depending on locale data
    await expect(clock).toHaveAttribute("data-clock-basis", "event");
    const utcNow = await page.evaluate(() => new Date().getUTCHours());
    const shown = Number((await clock.innerText()).slice(0, 2));
    expect(shown).toBe((utcNow + 9) % 24); // Tokyo, whatever zone this device is in
    await page.close();
    const dev = await open({ fmt: "12h" });
    await expect(dev.locator("[data-shell-clock]")).toHaveAttribute("data-clock-basis", "device");
    await expect(dev.locator("[data-shell-clock]")).toHaveText(/AM|PM/);
    // The nav is not re-rendered or re-measured by the clock tick.
    const before = await dev.evaluate(() => document.querySelector("nav[aria-label='Event navigation']")!.outerHTML);
    await dev.waitForTimeout(2300);
    expect(await dev.evaluate(() => document.querySelector("nav[aria-label='Event navigation']")!.outerHTML)).toBe(before);
    await dev.close();
  }, 30_000);

  it("Settings is always on the bar, health is worded, and a disconnected console is loud and persistent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ connection: "disconnected", stored: { "kf.nav.v1.user-aaaa": JSON.stringify({ v: 1, pinned: [] }) } });
    expect(await barLabels(page)).toEqual(["Settings"]); // an explicit empty selection is honoured; Settings cannot be removed
    await expect(page.getByRole("status").filter({ hasText: "Disconnected" })).toBeVisible();
    await page.close();
  });

  it("Settings → Navigation: draft, live preview, explicit save, reset to defaults, reload persistence, per-account", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ panel: "prefs", role: "viewer" }, { width: 1440, height: 900 }); // a viewer: the section is personal, not owner-only
    const panel = page.locator("[data-navigation-prefs]");
    await expect(panel).toContainText("Choose shortcuts for your navigation. Other tools are always available in More.");
    await expect(panel).toContainText("Your account, this browser");
    const box = (name: string) => panel.getByRole("checkbox", { name: new RegExp(`^${name}`) });
    for (const on of ["Plan", "Run", "Displays", "Settings"]) await expect(box(on)).toBeChecked();
    for (const off of ["Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help"]) await expect(box(off)).not.toBeChecked();
    await expect(box("Settings")).toBeDisabled();
    await expect(panel).toContainText("Settings is always on your bar");
    await expect(panel.getByRole("button", { name: "Save navigation" })).toBeDisabled(); // nothing to save yet
    await box("Brief").check();
    await box("Help").check();
    await expect(panel.locator("[data-nav-prefs-dirty]")).toBeVisible();
    expect((await panel.locator("[data-nav-prefs-preview] li").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim())).toEqual(["Plan", "Run", "Displays", "Brief", "Help", "Settings", "More", "Remote (always shown)"]);
    await expect(panel.locator("[data-nav-prefs-persistent]")).toContainText("Remote is always shown beside your navigation");
    await expect(panel.getByRole("checkbox", { name: /Remote/ })).toHaveCount(0); // not a removable shortcut
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]); // unsaved: the real bar has not changed
    await box("Reports").check(); // the draft survives further toggling
    await box("Reports").uncheck();
    await panel.getByRole("button", { name: "Save navigation" }).click();
    await expect(panel.getByRole("status")).toContainText("Saved.");
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Brief", "Help", "Settings"]);
    await page.reload();
    await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Brief", "Help", "Settings"]); // reload persistence
    await expect(box("Brief")).toBeChecked();
    // Reset resets the DRAFT only; saving then returns to the defaults ("nothing saved").
    await panel.getByRole("button", { name: "Reset selection to defaults" }).click();
    expect((await panel.locator("[data-nav-prefs-preview] li").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim())).toEqual(["Plan", "Run", "Displays", "Settings", "More", "Remote (always shown)"]);
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Brief", "Help", "Settings"]); // not saved yet
    await panel.getByRole("button", { name: "Save navigation" }).click();
    expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kf.nav")))).toEqual([]);
    // Plan, Run and Displays may be unpinned on purpose; everything stays findable in More.
    await box("Plan").uncheck();
    await panel.getByRole("button", { name: "Save navigation" }).click();
    expect(await barLabels(page)).toEqual(["Run", "Displays", "Settings"]);
    await page.locator('[data-nav-trigger="more"]').click();
    expect(await page.getByRole("link", { name: /^Plan/ }).count()).toBe(1);
    // Nothing but the preference changed.
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["kf.nav.v1.user-aaaa"]);
    await shot(page, "settings-navigation-1440");
    await page.close();
  });

  it("Settings → Navigation: failed storage is reported honestly, the draft is kept, and corrupt storage recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const storage of ["throw", "silent", "denied"]) {
      const page = await open({ panel: "prefs", storage }, { width: 1440, height: 900 });
      const panel = page.locator("[data-navigation-prefs]");
      await panel.getByRole("checkbox", { name: /^Brief/ }).check();
      if (storage === "denied") { // storage cannot be READ: saving is paused (nothing is written over an unknown value) and the fallback is labelled
        await expect(panel.locator("[data-nav-unreadable]")).toContainText("couldn't be read");
        await expect(panel.getByRole("button", { name: "Save navigation" })).toBeDisabled();
        await expect(panel.getByRole("checkbox", { name: /^Brief/ })).toBeChecked(); await page.close(); continue;
      }
      await panel.getByRole("button", { name: "Save navigation" }).click();
      await expect(panel.getByRole("alert"), storage).toContainText("Couldn't confirm this browser kept the change");
      await expect(panel.getByRole("checkbox", { name: /^Brief/ }), storage).toBeChecked(); // the draft is kept
      expect(await panel.getByText(/^Saved\.$/).count()).toBe(0); // never reported as saved
      expect(await barLabels(page)).toEqual(["Plan", "Run", "Displays", "Settings"]);
      await page.close();
    }
    const bad = await open({ panel: "prefs", stored: { "kf.nav.v1.user-aaaa": "{not json" } }, { width: 1440, height: 900 });
    expect(await barLabels(bad)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    await expect(bad.locator("[data-navigation-prefs]")).toContainText("can't be used");
    await bad.close();
    const junk = await open({ stored: { "kf.nav.v1.user-aaaa": JSON.stringify({ v: 1, pinned: ["help", "help", "bogus", 4, "plan", "remote"] }) } }, { width: 1440, height: 900 });
    expect(await barLabels(junk)).toEqual(["Plan", "Help", "Settings"]);
    await junk.close();
    const unknown = await open({ panel: "prefs", uid: null }, { width: 1440, height: 900 });
    await expect(unknown.locator("[data-navigation-prefs]")).toContainText("Waiting for your sign-in");
    await expect(unknown.getByRole("button", { name: "Save navigation" })).toBeDisabled();
    await unknown.close();
  });

  it("all optional shortcuts selected: nothing is lost at any width (extras overflow into More in order, or the compact form lists everything)", async (ctx) => {
    if (SKIP(ctx)) return;
    const all = JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "readiness", "script", "departments", "brief", "reports", "coordinate", "mycall", "help", "settings"] });
    for (const [w, h] of [[1920, 1080], [1440, 900], [1024, 600], [834, 600], [390, 844], [320, 700]] as const) {
      const page = await open({ stored: { "kf.nav.v1.user-aaaa": all } }, { width: w, height: h });
      const bar = (await barLabels(page)).map((t) => t.trim());
      await shot(page, `customized-all-optional-${w}x${h}`);
      await page.locator("[data-nav-trigger]").click();
      if (w <= 390 || w === 1024) await shot(page, `customized-all-optional-${w}x${h}-menu-open`);
      const rest = await page.locator("[data-nav-trigger]").evaluate((b) => [...document.getElementById(b.getAttribute("aria-controls")!)!.querySelectorAll("a")].map((a) => a.textContent!.replace("(opens in a new tab)", "").trim()));
      const order = ["Plan", "Run", "Displays", "Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help", "Settings"];
      expect(bar, `${w}: bar keeps registry order`).toEqual(order.filter((x) => bar.includes(x)));
      const direct = (await page.locator('nav[aria-label="Event navigation"] [data-nav-persistent] a:visible').allInnerTexts()).map((t) => t.replace("(opens in a new tab)", "").trim());
      expect(direct, `${w}: Remote directly visible, not in the menu`).toEqual(["Remote"]);
      expect(rest, `${w}: Remote not duplicated in the menu`).not.toContain("Remote");
      expect(new Set([...bar, ...rest, ...direct]).size, `${w}: all thirteen reachable`).toBe(13);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
      if (bar.length) expect(bar.slice(0, 3)).toEqual(["Plan", "Run", "Displays"]); // core links go last
      await page.close();
    }
  }, 60_000);

  // Contrast of the rendered text on the rendered header background (the glass blends over the page background; measured from computed
  // colours, not from token names).
  it("contrast: header text meets 4.5:1 on its rendered background (links, More, status, clock, heading, Account)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ rich: true });
    const ratios = await page.evaluate(() => {
      const parse = (c: string): [number, number, number, number] => {
        const m = c.match(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/);
        if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] === undefined ? 1 : +m[4]];
        const r = c.match(/rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?\)/);
        if (r) return [+r[1], +r[2], +r[3], r[4] === undefined ? 1 : +r[4]];
        const cv = document.createElement("canvas"); cv.width = cv.height = 1; const g = cv.getContext("2d")!; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
      };
      const over = (fg: number[], bg: number[]) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat([1]);
      const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const pageBg = parse(getComputedStyle(document.querySelector("main")!).backgroundColor);
      const pageBase = pageBg[3] < 1 ? over(pageBg, [0, 0, 0, 1]) : pageBg;
      const headerBg = over(parse(getComputedStyle(document.querySelector("[data-shell-header]")!).backgroundColor), pageBase);
      const out: Record<string, number> = {};
      const probes: [string, string][] = [["link", '[data-nav-id="run"]'], ["more", '[data-nav-trigger="more"]'], ["status", "[data-nav-mode] ~ * , header [role=status]"], ["clock", "[data-shell-clock]"], ["title", "[data-shell-title]"], ["eventName", "[data-event-trigger]"], ["session", "[aria-label^='Active session'] span"]];
      for (const [k, sel] of probes) {
        const el = document.querySelector(sel); if (!el) continue;
        const cs = getComputedStyle(el); let bg = headerBg; let n: Element | null = el; const stack: string[] = [];
        while (n && n !== document.querySelector("[data-shell-header]")) { const b = parse(getComputedStyle(n).backgroundColor); if (b[3] > 0) stack.unshift(getComputedStyle(n).backgroundColor); n = n.parentElement; }
        for (const b of stack) bg = over(parse(b), bg);
        const fg = over(parse(cs.color), bg);
        const [l1, l2] = [lum(fg), lum(bg)];
        out[k] = Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
      }
      return out;
    });
    if (SHOTS) (await import("node:fs")).writeFileSync(path.join(SHOTS, "contrast.json"), JSON.stringify(ratios, null, 2));
    for (const [k, v] of Object.entries(ratios)) expect(v, k).toBeGreaterThanOrEqual(4.5);
    expect(Object.keys(ratios).length).toBeGreaterThanOrEqual(6);
    await page.close();
  });

  it("200% text and 320px reflow: no lost function, no horizontal overflow, header grows instead of clipping", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[1280, 720], [640, 800], [320, 700]] as const) { // 640px = a 1280px window at 200% browser zoom
      const page = await open({ rich: true, longSession: "Day 1 · Opening plenary and welcome" }, { width: w, height: h });
      await page.addStyleTag({ content: "html{font-size:200% !important}" });
      await page.waitForTimeout(400);
      await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, hh: document.querySelector("[data-shell-header]")!.getBoundingClientRect().height }));
      if (m.sw > m.iw) console.warn("[overflow culprits]", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("header *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 8).map((e) => `${e.tagName}.${String((e as HTMLElement).className).slice(0, 60)} r=${Math.round(e.getBoundingClientRect().right)} w=${Math.round(e.getBoundingClientRect().width)}`))));
      expect(m.sw, `${w}@200%`).toBeLessThanOrEqual(m.iw);
      await page.locator("[data-nav-trigger]").click();
      const names = await page.locator("[data-nav-trigger]").evaluate((b) => [...document.getElementById(b.getAttribute("aria-controls")!)!.querySelectorAll("a")].map((a) => a.textContent!.replace("(opens in a new tab)", "").trim()));
      const bar = (await barLabels(page)).map((t) => t.trim());
      const direct = (await page.locator('nav[aria-label="Event navigation"] [data-nav-persistent] a:visible').allInnerTexts()).map((t) => t.replace("(opens in a new tab)", "").trim());
      expect(direct, `${w}@200%: Remote directly visible`).toEqual(["Remote"]);
      expect(names, `${w}@200%: Remote not duplicated in the menu`).not.toContain("Remote");
      expect(new Set([...names, ...bar, ...direct]).size, `${w}@200%`).toBe(13);
      const pop = await page.locator("[data-nav-trigger]").evaluate((b) => { const r = document.getElementById(b.getAttribute("aria-controls")!)!.getBoundingClientRect(); return { l: r.left, r: r.right, b: r.bottom }; });
      expect(pop.l).toBeGreaterThanOrEqual(7.5); expect(pop.r).toBeLessThanOrEqual(w - 7.5);
      await page.keyboard.press("Escape");
      await page.locator("[data-account-trigger]").click();
      await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
      if (SHOTS && w === 320) await shot(page, "text-200-320");
      await page.close();
    }
  }, 60_000);

  it("reduced motion: the menus do not animate", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await browser!.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
    await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa" }))}`);
    await page.locator("[data-nav-mode=bar]").waitFor();
    await page.locator('[data-nav-trigger="more"]').click();
    const anim = await page.locator('[data-nav-trigger="more"]').evaluate((b) => getComputedStyle(document.getElementById(b.getAttribute("aria-controls")!)!).animationName);
    expect(anim).toBe("none");
    await page.close();
  });

  it("command palette: every destination is findable from the registry, including on a tablet; canonical names with Console / Cue Sheet as aliases; Remote says it opens a new tab", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await preparedPalette.browser!.newPage({ viewport: { width: 834, height: 800 } });
    await page.goto(`file://${path.join(dirPalette, "index.html")}#${encodeURIComponent(JSON.stringify({}))}`);
    await page.waitForTimeout(500);
    await page.keyboard.press("Control+k");
    const input = page.getByRole("textbox", { name: "Command palette search" });
    await expect(input).toBeFocused();
    const rows = () => page.locator('[role="dialog"] button').allInnerTexts();
    const all = (await rows()).join("|");
    for (const name of ["Plan", "Run", "Displays", "Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help", "Settings", "Remote"]) expect(all, name).toContain(name);
    await input.fill("brief");
    expect(await rows()).toEqual([expect.stringContaining("Brief")]);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => (window as any).__pushed)).toEqual(["/e/event-1/brief"]); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.keyboard.press("Control+k");
    await input.fill("console");
    expect((await rows()).join("|")).toMatch(/^Run\s*Console/);
    await input.fill("cue sheet");
    expect((await rows()).join("|")).toMatch(/^Plan\s*Cue sheet/);
    await input.fill("remote");
    expect((await rows()).join("|")).toContain("Opens in a new tab");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => (window as any).__opened)).toEqual(["/e/event-1/remote"]); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.waitForTimeout(400);
    await page.keyboard.press("Control+k");
    await expect(input).toBeFocused();
    await input.fill("rehearsal");
    expect((await rows()).join("|")).toContain("Open rehearsal");
    await input.fill("log out");
    expect((await rows()).join("|")).toContain("Log out"); // the existing sign-out entry is untouched
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
    await page.close();
  });
});
