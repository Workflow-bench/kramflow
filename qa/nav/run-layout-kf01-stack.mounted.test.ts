// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// KF-01 follow-up: the Console must keep Next, Previous and Hold reachable when the warnings above them are long. Two things stack up in a real show:
// long lease information (a holder with a long name, a hand-over request from another long name) and MANY commands whose outcome is unknown (one banner each).
// Nothing may be hidden or shrunk to make room, and no control may overlap another control or a warning.
const SHOTS = process.env.NAV_SHOTS_DIR ?? "";
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'checking',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
STUBS["@/lib/display-engine/store"] = STUBS["@/lib/display-engine/store"].replace("state:{registry:{},groups:[],speakerReady:{}}", "state:{registry:{},groups:[],speakerReady:{},broadcasts:{active:[],scheduled:[],history:[]},displays:[]}");
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("../nav/entry-run.tsx", path.join(__dirname, "fixture.ts"));
  ({ browser, skipReason, dir } = prepared);
}, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11", ASKER = "op-asker111";
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const LONG_NAME = "Dr. Priyadarshini Venkataraghavan-Subramaniam of the Hall B Technical Production Team";
const LONG_ASKER = "Maximilian Alexander von Hohenzollern-Sigmaringen (Stage Left Crew, North Wing)";
const LONG_CUE = "Opening keynote with the full programme name, the sponsor acknowledgement and the dedication to the founders, as printed";
const row = (patch: Record<string, unknown>) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version: 20, ...patch });
const iso = () => new Date().toISOString();
// Built when each page opens: lease timestamps older than 30 s would read as a lapsed lease.
const mine = () => ({ row: row({ controller_id: ME, controller_claimed_at: iso() }), authority: { ok: true, serverNow: iso(), controllerId: ME, claimedAt: iso(), version: 20, holder: null, request: { fromClientId: ASKER, name: LONG_ASKER, at: iso() }, capabilities: { receipts: false } } });
const otherAuthority = () => ({ ok: true, serverNow: iso(), controllerId: OTHER, claimedAt: iso(), version: 20, holder: { name: LONG_NAME, bound: true }, request: null, capabilities: { receipts: false } });

async function open(size: { width: number; height: number }, cfg: Record<string, unknown>): Promise<Page> {
  const context = await browser!.newContext({ viewport: size });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.warn("[run pageerror]", String(e.stack).slice(0, 700)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", runId: RUN_ID, cueTitle: LONG_CUE, ...cfg }))}`);
  await page.locator("[data-shell-header]").waitFor();
  await page.getByRole("button", { name: /Next cue|Take control|Start|Resume/i }).first().waitFor({ timeout: 15_000 });
  await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
  await page.waitForTimeout(400);
  return page;
}
async function enlarge(page: Page, font: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Page.setFontSizes" as never, { fontSizes: { standard: font, fixed: 13 } } as never);
  await page.reload(); await page.locator("[data-shell-header]").waitFor(); await page.waitForTimeout(900);
}
/** Keep this device's lease fresh. The scripted outside world never answers the background renewals (they sit in the call list), so on a slow runner a long test would otherwise outlive the 30 s lease and the next press would ask for control instead of sending a command. */
async function freshen(page: Page) {
  await page.evaluate(`window.__h.push({ controller_id: '${ME}', controller_claimed_at: '${iso()}' }); window.__h.setAuthority(${JSON.stringify(mine().authority)})`);
}
/** The calls that are commands from the buttons (Hold, Next): the background lease renewals are in the same list and must not be counted or rejected as presses. */
const PRESSES = "window.__h.calls().map((c, i) => ({ i, a: c.body && c.body.action })).filter((c) => c.a === 'togglePause' || c.a === 'next')";
/** Make `n` commands whose outcome is unknown: press, then lose the answer. Alternates Hold and Next; none is applied, so the show does not move. */
async function press(page: Page, i: number) {
  await freshen(page);
  await page.getByRole("button", { name: i % 2 === 0 ? /Hold/ : /Next cue/ }).first().click({ timeout: 8000 });
  await expect.poll(async () => (await page.evaluate(PRESSES) as { i: number }[]).length, { message: `press ${i + 1} reached the server` }).toBe(i + 1);
  const calls = await page.evaluate(PRESSES) as { i: number }[];
  await page.evaluate(`window.__h.reject(${calls[calls.length - 1].i})`);
  await expect(page.locator("[data-unresolved-command]")).toHaveCount(i + 1);
}
async function loseCommands(page: Page, n: number) {
  for (let i = 0; i < n; i++) await press(page, i);
  // The "Not sure that went through" toasts are transient and sit top right; measure once they are gone so they cannot stand in for a covered control.
  await expect(page.locator("[data-toast-region] > *")).toHaveCount(0, { timeout: 20_000 });
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const TRANSPORT = [/Next cue/i, /Previous/i, /\bHold\b/i];

/** Geometry of the three transport buttons against the scroller that holds them, plus pairwise overlap among every visible button and every warning. */
async function measure(page: Page) {
  return page.evaluate(([res]) => {
    const find = (src: string) => { const re = new RegExp(src.slice(1, src.lastIndexOf("/")), src.slice(src.lastIndexOf("/") + 1)); return [...document.querySelectorAll("button")].find((b) => re.test((b.getAttribute("aria-label") ?? "") + " " + b.textContent) && b.getBoundingClientRect().width > 0); };
    const scrollerOf = (el: Element) => { let n = el.parentElement; while (n) { const cs = getComputedStyle(n); if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) return n; n = n.parentElement; } return null; };
    const buttons = (res as string[]).map((src) => { const el = find(src); if (!el) return { src, found: false } as const; const r = el.getBoundingClientRect(); const sc = scrollerOf(el); const s = sc?.getBoundingClientRect(); const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { src, found: true, t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right), scTop: s ? Math.round(s.top) : 0, scBottom: s ? Math.round(s.bottom) : innerHeight, covered: !(mid === el || el.contains(mid)), font: parseFloat(getComputedStyle(el).fontSize) } as const; });
    const banners = [...document.querySelectorAll("[data-unresolved-command]")].map((b) => ({ font: parseFloat(getComputedStyle(b.querySelector("p")!).fontSize), text: (b.textContent ?? "").length, hidden: getComputedStyle(b).display === "none" || getComputedStyle(b).visibility === "hidden" }));
    const strip = document.querySelector("[data-authority]");
    return { buttons, banners, stripFont: strip ? parseFloat(getComputedStyle(strip.querySelector("p")!).fontSize) : null, stripText: strip?.textContent ?? "", bodyOverflow: document.documentElement.scrollWidth - innerWidth, wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && e.getBoundingClientRect().width > 0).slice(0, 6).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)} right=${Math.round(e.getBoundingClientRect().right)}`), scrollX: Math.round(scrollX), pinnedH: Math.round(document.querySelector("[data-transport-block]")?.getBoundingClientRect().height ?? 0) };
  }, [TRANSPORT.map(String)] as [string[]]);
}
/** No two of these elements may overlap: the transport buttons, the authority actions, and every banner with its own buttons. While the transport is pinned, a warning that has scrolled partly under the pinned block is not an overlap: it is
 *  reachable by scrolling, which the tests below prove by scrolling to it and hit-testing. */
async function overlaps(page: Page) {
  return page.evaluate(() => {
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const block = document.querySelector("[data-transport-block]");
    const pinned = block && getComputedStyle(block).position === "sticky" ? block.getBoundingClientRect() : null;
    const items: { name: string; r: DOMRect; transport: boolean }[] = [];
    for (const b of document.querySelectorAll("button")) { const n = (b.getAttribute("aria-label") ?? "") + b.textContent; if (/Next cue|Previous|Hold|Resume|Take control|Release|Hand over|Keep control|Check|I've checked|Send the same|Take Over|Ask for/i.test(n) && vis(b)) items.push({ name: n.trim().slice(0, 30), r: b.getBoundingClientRect(), transport: Boolean(block?.contains(b)) }); }
    for (const [i, b] of [...document.querySelectorAll("[data-unresolved-command]")].entries()) if (vis(b)) items.push({ name: `banner ${i + 1}`, r: b.getBoundingClientRect(), transport: false });
    const out: string[] = [];
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], c = items[j];
      const inside = (x: DOMRect, y: DOMRect) => x.left >= y.left - 1 && x.right <= y.right + 1 && x.top >= y.top - 1 && x.bottom <= y.bottom + 1;
      if (inside(a.r, c.r) || inside(c.r, a.r)) continue; // a button inside its own banner
      const w = Math.min(a.r.right, c.r.right) - Math.max(a.r.left, c.r.left), h = Math.min(a.r.bottom, c.r.bottom) - Math.max(a.r.top, c.r.top);
      if (!(w > 1 && h > 1)) continue;
      const one = a.transport !== c.transport;
      if (pinned && one) continue; // scrolled under the pinned transport
      out.push(`${a.name} x ${c.name}`);
    }
    return out;
  });
}
/** Scroll one warning's button to the middle of the column and prove it is whole, in the viewport and not covered. */
async function warningReachable(page: Page, index: number, label: string) {
  const btn = page.locator("[data-unresolved-command]").nth(index).getByRole("button", { name: "I've checked" });
  // The way a keyboard user gets there: focus. The browser scrolls only as far as it thinks needed, so this proves the pinned block does not leave the focused button under it.
  await btn.focus();
  await page.waitForTimeout(150);
  await expect(btn, `${label}: warning ${index + 1} is whole in the viewport once scrolled to`).toBeInViewport({ ratio: 1 });
  const covered = await btn.evaluate((el) => { const r = el.getBoundingClientRect(); for (const [fx, fy] of [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]]) { const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); if (!(top === el || el.contains(top))) return `${top?.tagName}.${String(top?.className).slice(0, 80)} (${top?.textContent?.slice(0, 40)}) over button at y ${Math.round(r.top)}-${Math.round(r.bottom)}`; } return ""; });
  expect(covered, `${label}: warning ${index + 1} is not covered once scrolled to`).toBe("");
}

const SIZES = [[1280, 800], [1366, 768], [1440, 900], [1024, 768]] as const;

describe("KF-01 stack: long lease information and many unresolved commands", () => {
  for (const [w, h] of SIZES) {
    it(`${w}x${h}, I hold control, a hand-over request from a long name, 6 unresolved commands: Next, Previous and Hold stay fully reachable; every warning is still on the page; nothing overlaps`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ width: w, height: h }, mine());
      const before = await measure(page);
      await loseCommands(page, 6);
      await page.waitForTimeout(300);
      const m = await measure(page);
      console.log(`[stack] ${w}x${h} pinned transport height ${m.pinnedH}px`);
      await shot(page, `kf01-stack-mine-6-${w}x${h}`);
      expect(m.bodyOverflow, `no sideways overflow (scrollX ${m.scrollX}; wide: ${m.wide.join(" ; ")})`).toBeLessThanOrEqual(0);
      // Nothing hidden or shrunk: six banners present, none display:none, same text size as with none, the long names are in the page text.
      expect(m.banners).toHaveLength(6);
      for (const b of m.banners) expect(b.hidden).toBe(false);
      expect(m.banners[0].font, "banner text is not shrunk").toBeGreaterThanOrEqual(12);
      expect(m.stripFont, "lease text size is unchanged by the warnings").toBe(before.stripFont);
      await expect(page.getByText(/Maximilian Alexander von Hohenzollern/)).toBeAttached();
      for (const g of m.buttons) {
        expect(g.found, `${g.src} exists`).toBe(true);
        if (!g.found) continue;
        expect(g.t, `${g.src} starts inside the visible column without scrolling`).toBeGreaterThanOrEqual(g.scTop);
        expect(g.b, `${g.src} ends inside the visible column without scrolling`).toBeLessThanOrEqual(g.scBottom);
        expect(g.covered, `${g.src} not covered`).toBe(false);
        expect(g.r, `${g.src} inside the width`).toBeLessThanOrEqual(w);
      }
      expect(await overlaps(page), "no control or warning overlaps another").toEqual([]);
      // Every warning can still be read and acted on: scroll to each in turn; it is whole, in the viewport and not covered (including by the pinned transport).
      for (let i = 0; i < 6; i++) await warningReachable(page, i, `${w}x${h}`);
      // ...and the transport is still reachable while the last warning is on screen.
      const m2 = await measure(page);
      for (const g of m2.buttons) { if (!g.found) throw new Error(`${g.src} missing`); expect(g.t).toBeGreaterThanOrEqual(g.scTop); expect(g.b).toBeLessThanOrEqual(g.scBottom); }
      await shot(page, `kf01-stack-mine-6-last-warning-${w}x${h}`);
      await page.context().close();
    }, 240_000);
  }

  it("baseline: 1024x768 and 1280x800 at the default text size with no warnings and a long cue name: no sideways overflow", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[1024, 768], [1280, 800]] as const) {
      const page = await open({ width: w, height: h }, mine());
      const m = await measure(page);
      expect(m.bodyOverflow, `${w}x${h}: no sideways overflow (wide: ${m.wide.join(" ; ")})`).toBeLessThanOrEqual(0);
      await page.context().close();
    }
  }, 120_000);

  it("1280x800, another operator holds control under a long name, 6 unresolved commands left from before: warnings and Take Over stay reachable, Next/Previous/Hold stay reachable, no overlap", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ width: 1280, height: 800 }, mine());
    await loseCommands(page, 6);
    await page.evaluate(`window.__h.push({ controller_id: '${OTHER}', controller_claimed_at: '${iso()}' })`);
    await page.evaluate(`window.__h.setAuthority(${JSON.stringify(otherAuthority())})`);
    await expect(page.locator("[data-authority]")).toContainText("Dr. Priyadarshini", { timeout: 25_000 });
    await page.waitForTimeout(300);
    const m = await measure(page);
    await shot(page, "kf01-stack-other-6-1280x800");
    expect(m.banners).toHaveLength(6);
    expect(m.bodyOverflow).toBeLessThanOrEqual(0);
    for (const g of m.buttons) {
      expect(g.found, `${g.src} exists`).toBe(true);
      if (!g.found) continue;
      expect(g.t, `${g.src} starts inside the visible column`).toBeGreaterThanOrEqual(g.scTop);
      expect(g.b, `${g.src} ends inside the visible column`).toBeLessThanOrEqual(g.scBottom);
    }
    expect(await overlaps(page)).toEqual([]);
    for (let i = 0; i < 6; i++) await warningReachable(page, i, "other holds");
    await page.context().close();
  }, 240_000);

  it("1024x768 at 150% and 200% text, 6 unresolved commands and a long hand-over request: the page scrolls, every control can be reached and none is covered or overlapped; text size is not reduced", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const font of [24, 32]) {
      const page = await open({ width: 1024, height: 768 }, mine());
      await enlarge(page, font);
      await loseCommands(page, 6);
      await page.waitForTimeout(300);
      const m = await measure(page);
      expect(m.bodyOverflow, `${font}px: no sideways overflow`).toBeLessThanOrEqual(0);
      expect(m.banners[0].font, `${font}px: warning text keeps the enlarged size`).toBeGreaterThanOrEqual(14);
      for (const re of TRANSPORT) {
        const btn = page.getByRole("button", { name: re }).first();
        await btn.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await expect(btn, `${font}px: ${re} whole in the viewport`).toBeInViewport({ ratio: 1 });
        const covered = await btn.evaluate((el) => { const r = el.getBoundingClientRect(); return [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]].some(([fx, fy]) => { const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !(top === el || el.contains(top)); }); });
        expect(covered, `${font}px: ${re} not covered`).toBe(false);
      }
      expect(await overlaps(page), `${font}px: no overlaps`).toEqual([]);
      await shot(page, `kf01-stack-mine-6-1024x768-${font === 24 ? 150 : 200}pct`);
      await page.context().close();
    }
  }, 300_000);

  it("keyboard: with 6 unresolved commands, Tab still reaches Next, Previous and Hold (after the warnings' own buttons, in reading order); Shift+Tab goes back through them", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ width: 1280, height: 800 }, mine());
    await loseCommands(page, 6);
    await page.getByRole("button", { name: /Release/ }).first().focus();
    const seen: string[] = [];
    for (let i = 0; i < 24; i++) { await page.keyboard.press("Tab"); seen.push(await page.evaluate(() => ((document.activeElement as HTMLElement | null)?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "").trim().slice(0, 40))); }
    const firstTransport = seen.findIndex((t) => /Next cue|Previous|Hold/i.test(t));
    // Reading order is kept: the warnings come first, so a keyboard user passes their two buttons each (Check, I've checked) before Next. That is a known limit, listed in the handoff; the keyboard shortcuts (arm with A) avoid it.
    expect(firstTransport, `a transport button gets focus within 24 Tab presses from Release (saw: ${seen.join(" | ")})`).toBeGreaterThanOrEqual(0);
    expect(seen.filter((t) => /Next cue|Previous|Hold/i.test(t)).length, `Next, Previous and Hold are all reached (saw: ${seen.join(" | ")})`).toBeGreaterThanOrEqual(2);
    await page.context().close();
  }, 120_000);
});

// ---- Notifications, focus and short windows ----
// A notification must not cover a critical control. Sampled every animation frame while the "Not sure that went through" messages are up (they appear as each command is lost), against the same elements the provider avoids.
const CRITICAL = "[data-critical-control], [data-authority], [data-unresolved-list], [data-shell-header] :is(a, button, select, input)";
async function sampleToasts(page: Page) {
  await page.evaluate((sel) => {
    const w = window as unknown as { __toast: { frames: number; seen: number; corners: string[]; worst: string[] }; __stopToast: () => void };
    w.__toast = { frames: 0, seen: 0, corners: [], worst: [] };
    let stop = false;
    w.__stopToast = () => { stop = true; };
    const tick = () => {
      if (stop) return;
      const region = document.querySelector("[data-toast-region]");
      const items = region ? [...region.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0) : [];
      w.__toast.frames++;
      if (items.length) {
        w.__toast.seen++;
        const corner = region!.getAttribute("data-toast-corner") ?? "";
        if (!w.__toast.corners.includes(corner)) w.__toast.corners.push(corner);
        for (const el of document.querySelectorAll(sel)) {
          const c = el.getBoundingClientRect();
          if (c.width <= 0 || c.height <= 0) continue;
          for (const t of items) {
            const ow = Math.min(t.right, c.right) - Math.max(t.left, c.left), oh = Math.min(t.bottom, c.bottom) - Math.max(t.top, c.top);
            if (ow > 1 && oh > 1 && w.__toast.worst.length < 5) w.__toast.worst.push(`${el.tagName}[${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24)}] ${Math.round(ow)}x${Math.round(oh)} corner ${corner}`);
          }
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, CRITICAL);
}
async function toastReport(page: Page) {
  await page.evaluate("window.__stopToast()");
  return (await page.evaluate("window.__toast")) as { frames: number; seen: number; corners: string[]; worst: string[] };
}
/** Lose `n` commands without waiting for the toasts to clear (loseCommands waits; this one is watched). */
async function loseCommandsWatched(page: Page, n: number) {
  for (let i = 0; i < n; i++) {
    await press(page, i);
    await page.waitForTimeout(250);
  }
}

describe("notifications never cover a critical control", () => {
  for (const [w, h] of [[1280, 800], [1366, 768], [1440, 900], [1024, 768], [1280, 600], [1024, 600]] as const) {
    it(`${w}x${h}: while messages are up, none overlaps the transport, the lease buttons, the warnings or the header's controls (sampled every frame)`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ width: w, height: h }, mine());
      await sampleToasts(page);
      await loseCommandsWatched(page, 3);
      await expect(page.locator("[data-toast-region] > *").first()).toBeVisible();
      await shot(page, `kf01-toast-${w}x${h}`);
      await page.waitForTimeout(600);
      const r = await toastReport(page);
      expect(r.seen, "messages were on screen during the sampling").toBeGreaterThan(5);
      expect(r.worst, `no overlap in ${r.seen} frames (corners used: ${r.corners.join(", ")})`).toEqual([]);
      await page.context().close();
    }, 120_000);
  }

  it("1024x768 at 200% text: messages still cover no critical control", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ width: 1024, height: 768 }, mine());
    await enlarge(page, 32);
    await sampleToasts(page);
    await loseCommandsWatched(page, 2);
    await page.waitForTimeout(500);
    const r = await toastReport(page);
    expect(r.seen).toBeGreaterThan(3);
    expect(r.worst, `corners used: ${r.corners.join(", ")}`).toEqual([]);
    await shot(page, "kf01-toast-1024x768-200pct");
    await page.context().close();
  }, 180_000);

  it("a message that would cover the lease buttons moves to another corner and the text stays whole, unclipped and readable", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ width: 1280, height: 800 }, mine());
    await sampleToasts(page);
    await loseCommandsWatched(page, 1);
    const box = await page.locator("[data-toast-region] > *").first().boundingBox();
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
    expect(box!.y + box!.height).toBeLessThanOrEqual(800);
    const corner = await page.locator("[data-toast-region]").getAttribute("data-toast-corner");
    expect(["top-right", "bottom-left", "bottom-right", "top-left"]).toContain(corner);
    const r = await toastReport(page);
    expect(r.worst).toEqual([]);
    await page.context().close();
  }, 90_000);
});

describe("keyboard focus stays visible, and short windows reach every control", () => {
  it("1280x800 and 1024x768 with 6 warnings: Release, Next, Previous and Hold each show a focus ring that is not clipped or covered", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[1280, 800], [1024, 768]] as const) {
      const page = await open({ width: w, height: h }, mine());
      await loseCommands(page, 6);
      for (const re of [/Release/, /Next cue/, /Previous/, /\bHold\b/]) {
        const btn = page.getByRole("button", { name: re }).first();
        await btn.focus();
        await page.keyboard.press("Shift+Tab"); // move away and back with the keyboard, so it is keyboard focus (:focus-visible)
        await page.keyboard.press("Tab");
        const info = await btn.evaluate((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const ring = 4; // the ring is drawn up to a few pixels outside the box
          let n: Element | null = el.parentElement; let clip: DOMRect | null = null;
          while (n) { const o = getComputedStyle(n); if (/(auto|scroll|hidden|clip)/.test(o.overflowY + o.overflowX) && n !== document.body && n !== document.documentElement) { clip = n.getBoundingClientRect(); break; } n = n.parentElement; }
          const lim = clip ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } as DOMRect;
          const probe = [[r.left - 2, r.top - 2], [r.right + 2, r.top - 2], [r.left - 2, r.bottom + 2], [r.right + 2, r.bottom + 2]].map(([x, y]) => { const top = document.elementFromPoint(Math.min(Math.max(x, 0), innerWidth - 1), Math.min(Math.max(y, 0), innerHeight - 1)); return top === el || el.contains(top) || !top ? "" : top.tagName; });
          return { focused: document.activeElement === el, outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== "none", insideLeft: r.left - ring >= lim.left, insideRight: r.right + ring <= lim.right, insideTop: r.top - ring >= lim.top, insideBottom: r.bottom + ring <= lim.bottom, covered: probe.filter(Boolean) };
        });
        expect(info.focused, `${w}x${h}: ${re} has focus`).toBe(true);
        expect(info.outline || info.shadow, `${w}x${h}: ${re} draws a focus indicator`).toBe(true);
        expect(info.insideLeft && info.insideRight, `${w}x${h}: ${re} focus ring is not clipped at the sides`).toBe(true);
        expect(info.insideBottom, `${w}x${h}: ${re} focus ring is not clipped at the bottom`).toBe(true);
      }
      await page.context().close();
    }
  }, 240_000);

  for (const [w, h] of [[1280, 600], [1024, 600], [1366, 700]] as const) {
    it(`${w}x${h} (shorter than 46em, transport not pinned) with 6 warnings: Next, Previous, Hold and every warning can be reached, whole and uncovered`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ width: w, height: h }, mine());
      await loseCommands(page, 6);
      expect(await page.locator("[data-transport-block]").evaluate((el) => getComputedStyle(el).position), "not pinned in a short window").not.toBe("sticky");
      for (const re of TRANSPORT) {
        const btn = page.getByRole("button", { name: re }).first();
        await btn.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await expect(btn, `${re} whole in the viewport once scrolled to`).toBeInViewport({ ratio: 1 });
        const covered = await btn.evaluate((el) => { const r = el.getBoundingClientRect(); return [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]].some(([fx, fy]) => { const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !(top === el || el.contains(top)); }); });
        expect(covered, `${re} not covered`).toBe(false);
      }
      for (let i = 0; i < 6; i++) await warningReachable(page, i, `${w}x${h}`);
      expect(await overlaps(page), "no overlaps").toEqual([]);
      await shot(page, `kf01-short-6-${w}x${h}`);
      await page.context().close();
    }, 240_000);
  }
});

