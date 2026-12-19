// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// The ACTUAL Run page at the viewport sizes where the live audit measured the problem (1024x600: Take Control 619, Next 713,
// Previous/Resume 769 with a 226px header). Real shell header, real live store, real controls. Scripted outside world only.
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

const ME = "op-me000001", OTHER = "op-other11";
const fresh = () => new Date().toISOString();
const row = (patch: Record<string, unknown>) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version: 20, ...patch });
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const STATES: Record<string, Record<string, unknown>> = {
  "lease-free": { row: row({ controller_id: null, controller_claimed_at: null }), authority: { ok: true, serverNow: fresh(), controllerId: null, claimedAt: null, version: 20, holder: null, request: null, capabilities: { receipts: false } } },
  "held-by-another": { row: row({ controller_id: OTHER, controller_claimed_at: fresh() }), authority: { ok: true, serverNow: fresh(), controllerId: OTHER, claimedAt: fresh(), version: 20, holder: { name: "Sam Caller" }, request: null, capabilities: { receipts: false } } },
  "held-by-me": { row: row({ controller_id: ME, controller_claimed_at: fresh() }), authority: { ok: true, serverNow: fresh(), controllerId: ME, claimedAt: fresh(), version: 20, holder: null, request: null, capabilities: { receipts: false } } },
};
async function open(state: string, size: { width: number; height: number }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[run pageerror]", String(e.stack).slice(0, 700)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", runId: RUN_ID, ...STATES[state] }))}`);
  await page.locator("[data-shell-header]").waitFor();
  await page.getByRole("button", { name: /Next cue|Take control|Start|Resume/i }).first().waitFor({ timeout: 15_000 });
  await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
  await page.waitForTimeout(400);
  return page;
}
const measure = (page: Page) => page.evaluate(() => {
  const vis = (re: RegExp) => { const el = [...document.querySelectorAll("button")].find((b) => re.test((b.getAttribute("aria-label") ?? "") + " " + b.textContent) && b.getBoundingClientRect().width > 0); if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) }; };
  const hdr = document.querySelector("[data-shell-header]")!.getBoundingClientRect();
  return { iw: window.innerWidth, ih: window.innerHeight, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, header: Math.round(hdr.height * 100) / 100, next: vis(/Next cue/i), prev: vis(/Previous/i), take: vis(/Take control|Take over/i), hold: vis(/\\bHold\\b|Resume/i) };
});
const results: Record<string, unknown> = {};

describe("Run page: header budget and the critical command group at short heights", () => {
  it("1024x600 and 1280x720: commands start inside the first screen; lease-free and held-by-another included", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const state of Object.keys(STATES)) {
      for (const [w, h] of [[1024, 600], [1280, 720], [1440, 900], [834, 600], [390, 844], [320, 700]] as const) {
        const page = await open(state, { width: w, height: h });
        const m = await measure(page);
        results[`${state} ${w}x${h}`] = m;
        expect(m.iw).toBe(w); expect(m.ih).toBe(h);
        expect(m.scrollW, `${state} ${w}: no horizontal overflow`).toBeLessThanOrEqual(w);
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `run-${state}-${w}x${h}.png`) });
        await page.close();
      }
    }
    if (SHOTS) (await import("node:fs")).writeFileSync(path.join(SHOTS, "run-measurements.json"), JSON.stringify(results, null, 2));
    type M = ReturnType<typeof measure> extends Promise<infer T> ? T : never;
    const r = (k: string) => results[k] as M;
    // The live audit: header 148 / 226 / 226 / 183 at 1440 / 1280 / 1024 / 390, and Take Control / Next / Previous-Resume finishing at 619 / 713 / 769 at 1024x600.
    for (const state of Object.keys(STATES)) {
      expect(r(`${state} 1440x900`).header).toBeLessThanOrEqual(96);
      expect(r(`${state} 1280x720`).header).toBeLessThanOrEqual(96);
      expect(r(`${state} 1024x600`).header).toBeLessThanOrEqual(112);
      expect(r(`${state} 390x844`).header).toBeLessThanOrEqual(160);
      const m = r(`${state} 1024x600`);
      expect(m.next!.bottom, `${state}: Next inside the first screen`).toBeLessThanOrEqual(600);
      expect(m.prev!.bottom, `${state}: Previous inside the first screen`).toBeLessThanOrEqual(600);
      if (state !== "held-by-me") expect(m.take!.bottom, `${state}: Take Control / Take Over inside the first screen`).toBeLessThanOrEqual(600);
      for (const b of [m.next!, m.prev!]) expect(b.h, "command targets keep their size").toBeGreaterThanOrEqual(44);
    }
  }, 120_000);

  it("1024x600: the command group is in the viewport with no page scroll; the short layout does not apply to a tall window", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("lease-free", { width: 1024, height: 600 });
    await expect(page.locator('[data-run-layout="short-tablet"]')).toHaveCount(1);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    for (const name of [/Take Control/i, /Next cue/i, /Previous/i]) await expect(page.getByRole("button", { name }).first()).toBeInViewport({ ratio: 1 });
    // Nothing was hidden to get there: notes, authority, run basis and the timer corrections are all still on the page.
    for (const text of [/Notes/, /No one has control/, /This run follows/, /-0:30/]) await expect(page.getByText(text).first()).toBeVisible();
    // Real keyboard still reaches the transport in DOM order after the controls label.
    await page.getByRole("button", { name: /Take Control/i }).first().focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent ?? "")).toMatch(/Next cue|Open Readiness|Readiness/);
    await page.close();
    const tall = await open("lease-free", { width: 1024, height: 900 });
    await expect(tall.locator('[data-run-layout="short-tablet"]')).toHaveCount(0);
    await tall.close();
  });

  it("Run header: the session picker says it is the ACTIVE session before it is opened; Rehearse is an action, not a mode claim; no Live badge", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("lease-free", { width: 390, height: 844 });
    const picker = page.locator('[data-session-picker-role="active"]');
    await expect(picker).toHaveAttribute("aria-label", /^Active session: Day 1 · Morning\. Choose which session the displays show/);
    await expect(picker).toContainText("Active");
    const rehearse = page.getByRole("link", { name: "Open rehearsal" });
    await expect(rehearse).toContainText("Rehearse"); // a word, not an icon, even at 390
    await expect(rehearse).toHaveAttribute("href", "/e/event-1/rehearsal");
    expect(await rehearse.getAttribute("target")).toBeNull(); // revealing the link opens nothing and claims no lease
    const headerText = await page.locator("[data-shell-header]").innerText();
    expect(headerText).not.toMatch(/\bLive\b/i);
    expect(headerText).not.toMatch(/Rehearsal Mode/);
    await picker.click();
    await expect(page.getByRole("dialog", { name: "Choose the active session shown on displays" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-session-picker-role"))).toBe("active");
    await page.close();
  });

  it("Run header at 1440: one planned context band and one navigation band; the quiet healthy status has no fill", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("lease-free", { width: 1440, height: 900 });
    const rows = await page.evaluate(() => {
      const top = (sel: string) => Math.round(document.querySelector(sel)!.getBoundingClientRect().top);
      const status = [...document.querySelectorAll("[role=status]")].find((e) => /Console online/.test(e.textContent ?? "")) as HTMLElement;
      return { title: top("[data-shell-title]"), account: top("[data-account-trigger]"), nav: top("nav[aria-label='Event navigation'] a"), bg: getComputedStyle(status).backgroundColor, wsCue: document.querySelector("[data-workspace-cue]") ? "present" : "none" };
    });
    expect(Math.abs(rows.title - rows.account)).toBeLessThan(12); // identity, heading, status and Account share the first band
    expect(rows.nav).toBeGreaterThan(rows.title + 20); // navigation is the second band
    expect(rows.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(rows.wsCue, "the Event workspace filler is gone").toBe("none");
    await page.close();
  });

  // F3: the narrow anatomy. The default 320x700 Run header was 193px (153px before the refinement). Page context (Active session) and the
  // action (Rehearse) share one row, the navigation and the status share one, and nothing is shrunk, hidden or clipped.
  const open2 = async (state: string, size: { width: number; height: number }, touch = false): Promise<Page> => {
    const ctxP = await browser!.newContext({ viewport: size, hasTouch: touch, isMobile: touch });
    const page = await ctxP.newPage();
    page.on("pageerror", (e) => console.warn("[run pageerror]", String(e.stack).slice(0, 700)));
    await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", runId: RUN_ID, ...STATES[state] }))}`);
    await page.locator("[data-shell-header]").waitFor();
    await page.getByRole("button", { name: /Next cue|Take control|Start|Resume/i }).first().waitFor({ timeout: 15_000 });
    await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
    await page.waitForTimeout(400);
    return page;
  };
  const SHOTS_DIR = SHOTS;
  it("capture: Run header at the F3 sizes (screenshots and measurements only, no assertions)", async (ctx) => {
    if (SKIP(ctx) || !SHOTS) return;
    const out: Record<string, unknown> = {};
    for (const touch of [false, true]) {
      for (const [w, h] of [[320, 700], [360, 740], [390, 844], [1024, 600], [1280, 720], [1440, 900]] as const) {
        const page = await open2("lease-free", { width: w, height: h }, touch);
        out[`${touch ? "coarse" : "fine"} ${w}x${h}`] = await page.evaluate(() => ({ header: Math.round(document.querySelector("[data-shell-header]")!.getBoundingClientRect().height * 100) / 100, nav: (() => { const b = document.querySelector("nav[aria-label='Event navigation']")!.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; })(), account: (() => { const b = document.querySelector("[data-account-trigger]")!.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; })() }));
        await page.screenshot({ path: path.join(SHOTS, `cap-run-${touch ? "coarse" : "fine"}-${w}x${h}.png`), clip: { x: 0, y: 0, width: w, height: Math.min(h, 300) } });
        await page.context().close();
      }
    }
    (await import("node:fs")).writeFileSync(path.join(SHOTS, "cap-run-measurements.json"), JSON.stringify(out, null, 2));
  }, 180_000);

  it("F3: 320, 360 and 390 keep the Run header at 157px or less with normal pointer and text; every function is present and nothing overflows", async (ctx) => {
    if (SKIP(ctx)) return;
    const out: Record<string, unknown> = {};
    for (const state of ["lease-free", "held-by-another", "held-by-me"]) {
      for (const [w, h] of [[320, 700], [360, 740], [390, 844]] as const) {
        const page = await open2(state, { width: w, height: h });
        const m = await page.evaluate(() => {
          const r = (sel: string) => { const e = document.querySelector(sel) as HTMLElement | null; if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) }; };
          return { header: Math.round(document.querySelector("[data-shell-header]")!.getBoundingClientRect().height * 100) / 100, sw: document.documentElement.scrollWidth, session: r("[data-session-picker-role='active']"), rehearse: r("a[aria-label='Open rehearsal']"), nav: r("[data-nav-trigger]"), account: r("[data-account-trigger]"), status: r("[role=status]") };
        });
        out[`${state} ${w}x${h}`] = m;
        // Budget raised 153 → 157 for the persistent Remote link (measured, not guessed): at 390px the row holds 358px, the compact
        // "Navigate" disclosure plus Remote need at least 248px, and the connection/clock status is 151px, so the status takes its own line.
        // That one line is the whole difference at 390px fine pointer (121px before, 157px now); 320 and 360 are unchanged at 149.
        console.log("HDR", state, w, m.header, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("[data-shell-header] button, [data-shell-header] a, [data-shell-header] [data-shell-title], [data-shell-header] > div > div")].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top * 10) / 10, Math.round(r.height * 10) / 10, Math.round(r.width), (e.textContent || "").trim().slice(0, 18)]; }))));
        expect(m.header, `${state} ${w}: header budget`).toBeLessThanOrEqual(157);
        expect(m.sw, `${state} ${w}: no horizontal overflow`).toBeLessThanOrEqual(w);
        for (const k of ["session", "rehearse", "nav", "account", "status"] as const) expect(m[k], `${state} ${w}: ${k} is present`).not.toBeNull();
        // Context and action share a row; they are not stacked one above the other.
        expect(Math.abs(m.session!.top - m.rehearse!.top), `${state} ${w}: Active session and Rehearse share a row`).toBeLessThanOrEqual(2);
        expect(m.rehearse!.right, `${state} ${w}: Rehearse inside the viewport`).toBeLessThanOrEqual(w);
        // Controls keep their size and text stays readable (labels are words).
        expect(m.rehearse!.h).toBeGreaterThanOrEqual(32);
        expect(await page.getByRole("link", { name: "Open rehearsal" }).innerText()).toMatch(/Rehearse/);
        expect(await page.locator("[data-session-picker-role='active']").innerText()).toMatch(/Active\s+Day 1/);
        if (SHOTS_DIR && state === "lease-free") await page.screenshot({ path: path.join(SHOTS_DIR, `f3-run-${w}x${h}.png`), clip: { x: 0, y: 0, width: w, height: Math.min(h, 260) } });
        await page.context().close();
      }
    }
    if (SHOTS_DIR) (await import("node:fs")).writeFileSync(path.join(SHOTS_DIR, "f3-measurements.json"), JSON.stringify(out, null, 2));
  }, 120_000);

  it("F3: coarse pointer keeps real 44px targets with no overflow at 320, 360 and 390; the header may be taller only by the shared target floor", async (ctx) => {
    if (SKIP(ctx)) return;
    const out: Record<string, unknown> = {};
    for (const [w, h] of [[320, 700], [360, 740], [390, 844]] as const) {
      const page = await open2("lease-free", { width: w, height: h }, true);
      const m = await page.evaluate(() => ({ header: Math.round(document.querySelector("[data-shell-header]")!.getBoundingClientRect().height * 100) / 100, sw: document.documentElement.scrollWidth, targets: [...document.querySelectorAll("[data-shell-header] a, [data-shell-header] button")].filter((e) => e.getBoundingClientRect().width > 1).map((e) => [(e.getAttribute("aria-label") ?? e.textContent ?? "").slice(0, 24), Math.round(e.getBoundingClientRect().height)] as [string, number]) }));
      out[`coarse ${w}x${h}`] = m;
      expect(m.sw).toBeLessThanOrEqual(w);
      for (const [name, th] of m.targets) if (!/Clock/i.test(name)) expect(th, `${w}: ${name}`).toBeGreaterThanOrEqual(44); // the clock-health disclosure is an existing 32px control, carried
      if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `f3-run-coarse-${w}x${h}.png`), clip: { x: 0, y: 0, width: w, height: Math.min(h, 300) } });
      await page.context().close();
    }
    if (SHOTS_DIR) (await import("node:fs")).writeFileSync(path.join(SHOTS_DIR, "f3-coarse-measurements.json"), JSON.stringify(out, null, 2));
  }, 120_000);

  it("F3: enlarged text (200%) at 320 grows the header naturally, with no overflow and every function still reachable", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open2("lease-free", { width: 320, height: 700 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => {
      const hdr = document.querySelector("[data-shell-header]")!;
      const over = [...hdr.querySelectorAll("*")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && !e.closest(".sr-only") && r.right > 320.5; }).map((e) => (e.getAttribute("aria-label") ?? e.className ?? "").toString().slice(0, 40));
      return { sw: document.documentElement.scrollWidth, hsw: hdr.scrollWidth, over, header: hdr.getBoundingClientRect().height };
    });
    expect(m.over, "nothing in the header extends past the viewport").toEqual([]);
    expect(m.hsw).toBeLessThanOrEqual(320);
    for (const sel of ["[data-session-picker-role='active']", "a[aria-label='Open rehearsal']", "[data-nav-trigger]", "[data-account-trigger]"]) {
      const b = await page.locator(sel).boundingBox();
      expect(b, sel).not.toBeNull();
      expect(b!.x + b!.width, `${sel} inside the viewport`).toBeLessThanOrEqual(320.5);
    }
    if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, "f3-run-text200-320x700.png") });
    await page.context().close();
  }, 60_000);
});
