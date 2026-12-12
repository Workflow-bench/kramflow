// @vitest-environment node
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// Direct Remote access, mounted: the REAL shared header (EventShellHeader → EventNav) and the real Settings → Navigation panel with the
// real preference storage, in Chromium. Router and account source are the same scripted stand-ins as navigation.mounted.test.ts. No
// server, database, display or live account is involved: this is fixture evidence about layout, focus, links and storage only.
vi.setConfig({ testTimeout: 120_000 });
const SHOTS = process.env.NAV_SHOTS_DIR ?? "";
STUBS["next/navigation"] = `export const useRouter=()=>({push(p){(window.__pushed=window.__pushed||[]).push(p)},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>window.__path||'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `import {useSyncExternalStore} from 'react';
const store=window.__authStore=window.__authStore||{ls:new Set(),user:undefined};
const sub=(f)=>(store.ls.add(f),()=>store.ls.delete(f));
export const useAuth=()=>{const u=useSyncExternalStore(sub,()=>store.user,()=>store.user);const cfg=window.__cfg;const user=u===undefined?(cfg.user===undefined?{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'}:cfg.user):u;
return {status:'unlocked',identity:user,lock:async()=>true};};
window.__setAuthUser=(u)=>{store.user=u;store.ls.forEach(f=>f());};
export const AuthProvider=({children})=>children;`;

let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare("../nav/entry-header.tsx", path.join(__dirname, "fixture.ts"));
  ({ browser, skipReason } = prepared);
}, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const KEY = "kf.nav.v1.user-aaaa";
const ALL = JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "readiness", "script", "departments", "brief", "reports", "coordinate", "mycall", "help", "settings"] });
const PREFS: Record<string, Record<string, unknown>> = {
  defaults: {},
  "all-optional": { stored: { [KEY]: ALL } },
  "settings-only": { stored: { [KEY]: JSON.stringify({ v: 1, pinned: ["settings"] }) } },
  "stored-remote-pin": { stored: { [KEY]: JSON.stringify({ v: 1, pinned: ["plan", "remote", "settings"] }) } },
  corrupt: { stored: { [KEY]: "{not json" } },
  "denied-storage": { storage: "denied" },
  "long-labels": { rich: true, longSession: "Day 1 · Opening plenary and welcome, with the long sponsor acknowledgement", eventName: "The Annual International Conference on Wonderful Event Operations 2026" },
};
const WIDTHS: [number, number][] = [[320, 700], [390, 844], [600, 800], [768, 800], [1024, 600], [1280, 720], [1440, 900]];

async function open(cfg: Record<string, unknown>, size: { width: number; height: number }, opts: { coarse?: boolean; text?: 100 | 200 } = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, hasTouch: !!opts.coarse, isMobile: !!opts.coarse });
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  (page as unknown as { __errs: string[] }).__errs = errs;
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await page.locator("[data-shell-header]").waitFor();
  if (opts.text === 200) { await page.addStyleTag({ content: "html{font-size:200% !important}" }); await page.waitForTimeout(400); }
  await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
  await page.waitForTimeout(150);
  return page;
}
const remoteLink = (p: Page) => p.locator('nav[aria-label="Event navigation"] [data-nav-persistent="remote"] a');

type Box = { l: number; r: number; t: number; b: number };
async function geometry(p: Page) {
  return p.evaluate(() => {
    const box = (e: Element): Box => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
    const remote = document.querySelector('[data-nav-persistent="remote"] a')!;
    const others = [...document.querySelectorAll('nav[aria-label="Event navigation"] a, nav[aria-label="Event navigation"] button, [data-account-trigger], [data-shell-header] a, [data-shell-header] button')]
      .filter((e) => e !== remote && (e as HTMLElement).offsetParent !== null && e.getBoundingClientRect().width > 0);
    const label = remote.querySelector("span:not(.sr-only)") as HTMLElement;
    const ref = (document.querySelector('[data-nav-trigger] span') as HTMLElement) ?? label;
    const st = getComputedStyle(label);
    return {
      remote: box(remote),
      others: others.map((e) => ({ name: (e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 40), ...box(e) })),
      iw: window.innerWidth, sw: document.documentElement.scrollWidth, header: document.querySelector("[data-shell-header]")!.getBoundingClientRect().height,
      mode: document.querySelector("[data-nav-mode]")!.getAttribute("data-nav-mode"),
      fontPx: parseFloat(st.fontSize), refFontPx: parseFloat(getComputedStyle(ref).fontSize),
      clipped: label.scrollWidth > label.clientWidth + 0.5, overflow: st.textOverflow, whiteSpace: st.whiteSpace,
      remoteLinks: document.querySelectorAll('a[data-nav-id="remote"]').length,
      bodyOverflowX: getComputedStyle(document.body).overflowX,
    };
  });
}
const overlaps = (a: Box, b: Box) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

describe("Remote is directly in the navigation, everywhere", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[remote-direct mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("matrix: 7 widths × 100/200% text × fine/coarse pointer × 7 preference states: visible before any menu, once, right URL, no duplicate in More, no overlap, no overflow, no shrink-to-fit", async (ctx) => {
    if (SKIP(ctx)) return;
    const rows: Record<string, unknown>[] = [];
    for (const [prefName, cfg] of Object.entries(PREFS)) {
      for (const coarse of [false, true]) {
        for (const text of [100, 200] as const) {
          for (const [w, h] of WIDTHS) {
            const label = `${prefName} ${w}x${h} ${coarse ? "coarse" : "fine"} ${text}%`;
            const page = await open(cfg, { width: w, height: h }, { coarse, text });
            const link = remoteLink(page);
            await expect(link, label).toBeVisible(); // directly visible: no menu has been opened yet
            await expect(link, label).toHaveAttribute("href", "/e/event-1/remote");
            await expect(link, label).toHaveAttribute("target", "_blank");
            await expect(link, label).toHaveAttribute("rel", "noopener noreferrer");
            await expect(link, label).toContainText("opens in a new tab"); // the new-tab disclosure, in words
            const g = await geometry(page);
            expect(g.remoteLinks, `${label}: exactly one Remote link`).toBe(1);
            expect(g.sw, `${label}: no page overflow`).toBeLessThanOrEqual(g.iw);
            expect(g.remote.r, `${label}: Remote inside the viewport`).toBeLessThanOrEqual(g.iw + 0.5);
            expect(g.remote.l, `${label}: Remote inside the viewport`).toBeGreaterThanOrEqual(-0.5);
            for (const o of g.others) expect(overlaps(g.remote, o), `${label}: Remote overlaps ${o.name}`).toBe(false);
            expect(g.clipped, `${label}: Remote label clipped`).toBe(false);
            expect(g.fontPx, `${label}: Remote text not shrunk`).toBeGreaterThanOrEqual(g.refFontPx - 0.01);
            // More (or the compact menu) never lists Remote again.
            await page.locator("[data-nav-trigger]").click();
            const listed = await page.locator("[data-nav-trigger]").evaluate((b) => [...document.getElementById(b.getAttribute("aria-controls")!)!.querySelectorAll("a")].map((a) => a.textContent!.trim()));
            expect(listed.some((t) => t.startsWith("Remote")), `${label}: Remote duplicated in the menu`).toBe(false);
            await page.keyboard.press("Escape");
            rows.push({ label, header: Math.round(g.header * 100) / 100, mode: g.mode, remote: g.remote, fontPx: g.fontPx });
            expect((page as unknown as { __errs: string[] }).__errs, label).toEqual([]);
            if (SHOTS && prefName === "defaults" && !coarse) await page.screenshot({ path: path.join(SHOTS, `matrix-${w}x${h}-${text}.png`), clip: { x: 0, y: 0, width: w, height: Math.min(h, 320) } });
            await page.context().close();
          }
        }
      }
    }
    if (SHOTS) writeFileSync(path.join(SHOTS, "remote-matrix.json"), JSON.stringify(rows, null, 2));
  }, 1_200_000);

  it("keyboard: Remote is reached by Tab before any menu opens, shows the focus ring, and Enter opens the event's Remote in a real new tab", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[390, 844], [1280, 720]] as const) {
      const page = await open({}, { width: w, height: h });
      let reached = false;
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate(() => document.activeElement?.closest("[data-nav-persistent]") !== null)) { reached = true; break; }
        expect(await page.locator("[data-nav-trigger]").getAttribute("aria-expanded"), `${w}: no menu opened on the way`).not.toBe("true");
      }
      expect(reached, `${w}: Tab reaches Remote`).toBe(true);
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).matches(":focus-visible")), `${w}: focus-visible`).toBe(true);
      expect(await page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow), `${w}: focus ring drawn`).not.toBe("none");
      // The harness is a file:// page, where /e/event-1/remote does not exist. Resolve relative links against a routed test origin instead,
      // so the real popup's real URL can be read (the link's own href is unchanged).
      await page.context().route("http://kramflow.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>Remote</title>remote" }));
      await page.evaluate(() => { const b = document.createElement("base"); b.href = "http://kramflow.test/"; document.head.prepend(b); });
      const [popup] = await Promise.all([page.context().waitForEvent("page"), page.keyboard.press("Enter")]);
      await popup.waitForLoadState("domcontentloaded");
      expect(popup.url(), `${w}: the new tab is the event's Remote`).toBe("http://kramflow.test/e/event-1/remote");
      expect(popup.url()).not.toMatch(/session/); // no browsed Plan session is forwarded
      expect(await popup.evaluate(() => window.opener), `${w}: noopener`).toBeNull();
      expect(page.url(), `${w}: the console tab stays where it was`).toMatch(/index\.html#/);
      await page.context().close();
    }
  });

  it("a Plan route with a browsed session still links only to the event's Remote (no session carried over)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ path: "/e/event-1/operator/cue-sheet?session=session-b#row-4" }, { width: 1280, height: 720 });
    await expect(remoteLink(page)).toHaveAttribute("href", "/e/event-1/remote");
    await page.context().close();
  });

  it("menu open while resizing: the disclosure stays mounted, stays open with focus, and Remote stays visible across bar ↔ compact", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, { width: 1280, height: 720 });
    await page.locator("[data-nav-trigger]").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-nav-trigger]")).toHaveAttribute("aria-expanded", "true");
    const handle = await page.locator("[data-nav-trigger]").elementHandle();
    for (const w of [600, 390, 320, 768, 1280]) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(250);
      expect(await handle!.evaluate((b) => b.isConnected), `${w}: same disclosure element`).toBe(true);
      await expect(page.locator("[data-nav-trigger]"), `${w}: still open`).toHaveAttribute("aria-expanded", "true");
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-nav-trigger")), `${w}: focus kept`).toBe(true);
      await expect(remoteLink(page), `${w}: Remote visible`).toBeVisible();
    }
    await page.context().close();
  });

  it("identity switch and saved preferences: Remote never depends on pins; Settings explains it and offers no checkbox; Save and Reset keep it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ panel: "prefs", stored: { [KEY]: ALL } }, { width: 1440, height: 900 });
    await expect(remoteLink(page)).toBeVisible();
    const panel = page.locator("[data-navigation-prefs]");
    await expect(panel.getByRole("checkbox", { name: /Remote/ })).toHaveCount(0);
    await expect(panel.locator("[data-nav-prefs-persistent]")).toContainText("Remote is always shown");
    await expect(panel.locator("[data-nav-prefs-preview-persistent]")).toContainText("Remote");
    await panel.getByRole("button", { name: "Reset selection to defaults" }).click();
    await panel.getByRole("button", { name: "Save navigation" }).click();
    await expect(remoteLink(page)).toBeVisible();
    await panel.getByRole("checkbox", { name: /^Plan/ }).uncheck();
    await panel.getByRole("checkbox", { name: /^Run/ }).uncheck();
    await panel.getByRole("checkbox", { name: /^Displays/ }).uncheck();
    await panel.getByRole("button", { name: "Save navigation" }).click();
    await expect(remoteLink(page)).toBeVisible(); // Settings-only bar
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).pinned, KEY)).toEqual(["settings"]); // nothing about Remote stored
    await page.evaluate(() => (window as unknown as { __setUser: (id: string | null) => void }).__setUser("user-bbbb"));
    await page.waitForTimeout(200);
    await expect(remoteLink(page)).toBeVisible(); // a different account (no stored prefs)
    await page.evaluate(() => (window as unknown as { __setUser: (id: string | null) => void }).__setUser(null));
    await page.waitForTimeout(200);
    await expect(remoteLink(page)).toBeVisible(); // sign-in not yet confirmed: defaults, Remote still there
    await page.context().close();
  });

  it("capture: header height and the first live control's position at the Run-relevant sizes (measurements only)", async (ctx) => {
    if (SKIP(ctx) || !SHOTS) return;
    const out: Record<string, unknown> = {};
    for (const coarse of [false, true]) {
      for (const [w, h] of [[320, 568], [320, 700], [390, 844], [600, 800], [768, 800], [1024, 600], [1280, 720], [1440, 900]] as const) {
        const page = await open({ rich: true, path: "/e/event-1/operator", title: "Run" }, { width: w, height: h }, { coarse });
        out[`${coarse ? "coarse" : "fine"} ${w}x${h}`] = await page.evaluate(() => ({ header: Math.round(document.querySelector("[data-shell-header]")!.getBoundingClientRect().height * 100) / 100, firstControlTop: Math.round(document.getElementById("first-control")!.getBoundingClientRect().top), mode: document.querySelector("[data-nav-mode]")!.getAttribute("data-nav-mode") }));
        await page.context().close();
      }
    }
    writeFileSync(path.join(SHOTS, "header-measurements.json"), JSON.stringify(out, null, 2));
  }, 300_000);
});
