// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// KF-01 and KF-02 on the ACTUAL Run page at the viewport sizes where the live audit measured the problem (1024x600: Take Control 619, Next 713,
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
// A function, not a constant: the lease timestamps must be taken when each page opens. As a constant they were taken when the file loaded, aged past the 30 s lease during a long file, and the later tests then saw a lapsed lease with no Release button.
const states = (): Record<string, Record<string, unknown>> => ({
  "lease-free": { row: row({ controller_id: null, controller_claimed_at: null }), authority: { ok: true, serverNow: fresh(), controllerId: null, claimedAt: null, version: 20, holder: null, request: null, capabilities: { receipts: false } } },
  "held-by-another": { row: row({ controller_id: OTHER, controller_claimed_at: fresh() }), authority: { ok: true, serverNow: fresh(), controllerId: OTHER, claimedAt: fresh(), version: 20, holder: { name: "Sam Caller" }, request: null, capabilities: { receipts: false } } },
  "held-by-me": { row: row({ controller_id: ME, controller_claimed_at: fresh() }), authority: { ok: true, serverNow: fresh(), controllerId: ME, claimedAt: fresh(), version: 20, holder: null, request: null, capabilities: { receipts: false } } },
});
async function open(state: string, size: { width: number; height: number }, opts: { touch?: boolean; cueTitle?: string } = {}): Promise<Page> {
  const context = await browser!.newContext({ viewport: size, hasTouch: Boolean(opts.touch) });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.warn("[run pageerror]", String(e.stack).slice(0, 700)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", runId: RUN_ID, ...(opts.cueTitle ? { cueTitle: opts.cueTitle } : {}), ...states()[state] }))}`);
  await page.locator("[data-shell-header]").waitFor();
  await page.getByRole("button", { name: /Next cue|Take control|Start|Resume/i }).first().waitFor({ timeout: 15_000 });
  await page.locator("[data-nav-mode]:not([data-nav-mode=measuring])").waitFor();
  await page.waitForTimeout(400);
  return page;
}

// KF-01 (A01-001, A04-010): on a laptop the Controls column is its own scroller that opens at the top. Next, Previous and Hold (and Take Control or Release) must be fully inside what is visible on a fresh load, without scrolling.
// KF-02 (A02-001, A04-013): with the browser's default text enlarged to 150% and 200% (the audit's method, CDP Page.setFontSizes: 24 and 32 px) at 1024x768 and 1280x800, the layout falls back to one column: no horizontal overflow,
// nothing paints over a critical control (elementFromPoint at its centre is the control itself), and every one can be scrolled into the viewport. SYNTHETIC: real Run page, shell header and live store over a scripted outside world; real browser zoom is not used.
const CONTROLS = [/Next cue/i, /Previous/i, /\bHold\b/i];
async function geometry(page: Page, extra: RegExp[]) {
  return page.evaluate(([res]) => {
    const find = (src: string) => { const re = new RegExp(src.slice(1, src.lastIndexOf("/")), src.slice(src.lastIndexOf("/") + 1)); return [...document.querySelectorAll("button")].find((b) => re.test((b.getAttribute("aria-label") ?? "") + " " + b.textContent) && b.getBoundingClientRect().width > 0); };
    const scrollerOf = (el: Element) => { let n = el.parentElement; while (n) { const cs = getComputedStyle(n); if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) return n; n = n.parentElement; } return null; };
    return (res as string[]).map((src) => {
      const el = find(src); if (!el) return { src, found: false } as const;
      const r = el.getBoundingClientRect(); const sc = scrollerOf(el); const s = sc?.getBoundingClientRect();
      return { src, found: true, l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), scTop: s ? Math.round(s.top) : 0, scBottom: s ? Math.round(s.bottom) : innerHeight };
    });
  }, [[...CONTROLS, ...extra].map(String)] as [string[]]);
}
const authorityOf = (state: string) => (state === "held-by-me" ? [/Release/i] : state === "lease-free" ? [/Take control/i] : [/Take over/i]);

describe("KF-01: transport is inside the visible Controls column on a fresh load at laptop sizes", () => {
  it("1280x800, 1366x768 and 1440x900, lease free, held by me and held by another: Next, Previous, Hold and the authority control are fully visible without scrolling", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const state of ["lease-free", "held-by-me", "held-by-another"]) for (const [w, h] of [[1280, 800], [1366, 768], [1440, 900]] as const) {
      const page = await open(state, { width: w, height: h });
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      for (const g of await geometry(page, authorityOf(state))) {
        expect(g.found, `${state} ${w}x${h}: ${g.src} exists`).toBe(true);
        if (!g.found) continue;
        expect(g.t, `${state} ${w}x${h}: ${g.src} starts inside the visible column`).toBeGreaterThanOrEqual(g.scTop);
        expect(g.b, `${state} ${w}x${h}: ${g.src} ends inside the visible column`).toBeLessThanOrEqual(g.scBottom);
        expect(g.r, `${state} ${w}x${h}: ${g.src} inside the width`).toBeLessThanOrEqual(w);
      }
      // Nothing was removed to get there: the explanatory cards are still on the page, below the buttons.
      for (const text of [/This run follows/, /Notes/]) await expect(page.getByText(text).first()).toBeAttached();
      await page.context().close();
    }
  }, 240_000);
  it("DOM and keyboard order: the buttons come before the cards that moved below them, and Tab from Take Control reaches Next", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("lease-free", { width: 1280, height: 800 });
    const order = await page.evaluate(() => { const next = [...document.querySelectorAll("button")].find((b) => /Next cue/i.test(b.getAttribute("aria-label") ?? "")); const basis = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && /This run follows/.test(e.textContent ?? "")); return next && basis ? Boolean(next.compareDocumentPosition(basis) & Node.DOCUMENT_POSITION_FOLLOWING) : null; });
    expect(order, "the run-basis card follows the transport").toBe(true);
    await page.getByRole("button", { name: /Take Control/i }).first().focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent ?? "")).toMatch(/Next cue|Readiness|Keyboard/i);
    await page.context().close();
  });
});

describe("KF-02: enlarged default text at 1024x768 and 1280x800 keeps every critical control usable", () => {
  for (const [w, h] of [[1024, 768], [1280, 800]] as const) for (const font of [24, 32]) {
    it(`${w}x${h} at ${font === 24 ? "150" : "200"}% text: one column, no sideways overflow, no control covered, every control can be scrolled into the viewport`, async (ctx) => {
      if (SKIP(ctx)) return;
      for (const state of ["lease-free", "held-by-me"]) {
        const page = await open(state, { width: w, height: h });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Page.enable");
        await cdp.send("Page.setFontSizes" as never, { fontSizes: { standard: font, fixed: 13 } } as never);
        await page.reload(); await page.locator("[data-shell-header]").waitFor(); await page.waitForTimeout(900);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${state}: no horizontal overflow`).toBeLessThanOrEqual(w);
        for (const re of [...CONTROLS, ...authorityOf(state)]) {
          const btn = page.getByRole("button", { name: re }).first();
          await btn.evaluate((el) => el.scrollIntoView({ block: "center" })); // reachable by scrolling: centred, so a fractional-pixel edge or a sticky header cannot hide it
          const box = (await btn.boundingBox())!;
          expect(box, `${state}: ${re} has a box`).toBeTruthy();
          expect(box.x, `${state}: ${re} not cut off at the left`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${state}: ${re} not cut off at the right`).toBeLessThanOrEqual(w);
          await expect(btn, `${state}: ${re} fully in the viewport once scrolled to`).toBeInViewport({ ratio: 1 });
          const covered = await btn.evaluate((el) => { const r = el.getBoundingClientRect(); const pts = [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]]; return pts.some(([fx, fy]) => { const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !(top === el || el.contains(top)); }); });
          expect(covered, `${state}: nothing paints over ${re}`).toBe(false);
        }
        // No two panel headings share a row at these widths (the audit's overlap of Program over Live Now): each of the three region labels has its own band.
        const bands = await page.evaluate(() => ["Program", "Live Now", "Controls"].map((t) => { const e = [...document.querySelectorAll("h1,h2,h3,[class*='label'],span,p,div")].find((x) => x.children.length === 0 && x.textContent?.trim() === t); if (!e) return null; const r = e.getBoundingClientRect(); return { t, top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY) }; }).filter(Boolean));
        for (let i = 0; i < bands.length; i++) for (let j = i + 1; j < bands.length; j++) { const a = bands[i]!, b = bands[j]!; expect(a.bottom <= b.top || b.bottom <= a.top, `${state}: ${a.t} and ${b.t} do not overlap`).toBe(true); }
        await page.context().close();
      }
    }, 240_000);
  }
});

// ---- Round 2 of this slice: the live cue itself, short heights, touch, keyboard, open panels, long content, and screenshots next to the geometry. ----
const LONG = "Opening keynote with the full programme name, the sponsor acknowledgement and the dedication to the founders, as printed";
async function enlarge(page: Page, font: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Page.setFontSizes" as never, { fontSizes: { standard: font, fixed: 13 } } as never);
  await page.reload(); await page.locator("[data-shell-header]").waitFor(); await page.waitForTimeout(900);
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
async function reachable(page: Page, state: string, label: string, w: number) {
  for (const re of [...CONTROLS, ...authorityOf(state)]) {
    const btn = page.getByRole("button", { name: re }).first();
    await btn.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = (await btn.boundingBox())!;
    expect(box, `${label}: ${re} has a box`).toBeTruthy();
    expect(box.x, `${label}: ${re} not cut at the left`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${label}: ${re} not cut at the right`).toBeLessThanOrEqual(w);
    await expect(btn, `${label}: ${re} fully in the viewport once scrolled to`).toBeInViewport({ ratio: 1 });
    const covered = await btn.evaluate((el) => { const r = el.getBoundingClientRect(); return [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]].some(([fx, fy]) => { const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !(top === el || el.contains(top)); }); });
    expect(covered, `${label}: nothing paints over ${re}`).toBe(false);
  }
}

describe("KF-02 (live cue): the title and the countdown stay readable with enlarged text and a long cue name", () => {
  for (const [w, h] of [[1024, 768], [1280, 800]] as const) for (const font of [24, 32]) {
    it(`${w}x${h} at ${font === 24 ? "150" : "200"}% text, long cue name: the title wraps inside the width, the countdown is whole, large and clear of the title`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open("held-by-me", { width: w, height: h }, { cueTitle: LONG });
      await enlarge(page, font);
      const m = await page.evaluate(() => {
        const live = document.querySelector("[aria-live=polite]");
        const title = [...document.querySelectorAll("[aria-live=polite] p")].find((p) => /Opening keynote/.test(p.textContent ?? ""));
        const cd = document.querySelector("[data-countdown]");
        if (!live || !title || !cd) return null;
        const rect = (e: Element) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top + scrollY, b: r.bottom + scrollY, w: r.width, h: r.height }; };
        return { title: rect(title), cd: rect(cd), titleClipped: title.scrollWidth > title.clientWidth + 1, cdClipped: cd.scrollWidth > cd.clientWidth + 1, cdFont: parseFloat(getComputedStyle(cd).fontSize), titleFont: parseFloat(getComputedStyle(title).fontSize), cdText: cd.textContent ?? "", scrollW: document.documentElement.scrollWidth };
      });
      expect(m, "live title and countdown exist").toBeTruthy();
      if (!m) return;
      expect(m.scrollW, "no sideways overflow").toBeLessThanOrEqual(w);
      expect(m.title.l, "title not cut at the left").toBeGreaterThanOrEqual(0);
      expect(m.title.r, "title not cut at the right").toBeLessThanOrEqual(w);
      expect(m.titleClipped, "title text is not clipped (it wraps)").toBe(false);
      expect(m.titleFont, "title stays at least 16px").toBeGreaterThanOrEqual(16);
      expect(m.cd.l, "countdown not cut at the left").toBeGreaterThanOrEqual(0);
      expect(m.cd.r, "countdown not cut at the right").toBeLessThanOrEqual(w);
      expect(m.cdClipped, "countdown is whole").toBe(false);
      expect(m.cdFont, "countdown is the large figure").toBeGreaterThanOrEqual(24);
      expect(/\d/.test(m.cdText), "countdown shows digits").toBe(true);
      expect(m.title.b <= m.cd.t || m.cd.b <= m.title.t, "title and countdown do not overlap").toBe(true);
      await shot(page, `kf02-live-cue-${w}x${h}-${font}px`);
      await page.context().close();
    }, 120_000);
  }
});

describe("KF-01/KF-02: short heights, keyboard, touch and open panels", () => {
  it("short windows (1024x600, 1280x600): every critical control can be scrolled to, fully, and nothing covers it, at 100% and with enlarged text", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const state of ["lease-free", "held-by-me"]) for (const [w, h, font] of [[1024, 600, 0], [1280, 600, 0], [1024, 600, 24]] as const) {
      const page = await open(state, { width: w, height: h });
      if (font) await enlarge(page, font);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${state} ${w}x${h}@${font}: no sideways overflow`).toBeLessThanOrEqual(w);
      await shot(page, `kf01-short-${state}-${w}x${h}-${font || 16}px`);
      await reachable(page, state, `${state} ${w}x${h}@${font || 16}px`, w);
      await page.context().close();
    }
  }, 240_000);
  it("keyboard: with 200% text at 1024x768, Tab reaches Next, Previous and Hold; each is whole, inside the width and not covered when it has focus", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("held-by-me", { width: 1024, height: 768 });
    await enlarge(page, 32);
    const seen = new Set<string>();
    for (let i = 0; i < 80 && seen.size < 3; i++) {
      await page.keyboard.press("Tab");
      const st = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null; if (!el) return null;
        const label = (el.getAttribute("aria-label") ?? "") + " " + (el.textContent ?? "");
        const key = /Next cue/i.test(label) ? "next" : /Previous/i.test(label) ? "previous" : /\bHold\b/i.test(label) ? "hold" : "";
        if (!key) return null;
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { key, l: r.left, r: r.right, t: r.top, b: r.bottom, covered: !(top === el || el.contains(top)), vh: innerHeight, vw: innerWidth };
      });
      if (!st) continue;
      seen.add(st.key);
      expect(st.l, `${st.key} focused: not cut at the left`).toBeGreaterThanOrEqual(0);
      expect(st.r, `${st.key} focused: not cut at the right`).toBeLessThanOrEqual(st.vw);
      expect(st.t >= -1 && st.b <= st.vh + 1, `${st.key} focused: the browser scrolled it fully into view`).toBe(true);
      expect(st.covered, `${st.key} focused: not covered`).toBe(false);
    }
    expect([...seen].sort(), "Tab reached all three").toEqual(["hold", "next", "previous"]);
    await shot(page, "kf02-keyboard-1024x768-32px");
    await page.context().close();
  }, 120_000);
  it("touch: with a touch screen at 1024x768 (100% and 150% text) the controls are at least 44x44, 8px apart, and a tap lands on each", async (ctx) => {
    if (SKIP(ctx)) return;
    // One fresh page per control: a tap on Next sends a command and the controls are busy until it is answered, which is correct behaviour, not what is measured here.
    for (const font of [0, 24]) for (const [key, re] of [["next", /Next cue/i], ["previous", /Previous/i], ["hold", /\bHold\b/i]] as const) {
      const page = await open("held-by-me", { width: 1024, height: 768 }, { touch: true });
      if (font) await enlarge(page, font);
      const btn = page.getByRole("button", { name: re }).first();
      await btn.evaluate((el) => { el.scrollIntoView({ block: "center" }); (window as unknown as Record<string, number>).__down = 0; el.addEventListener("pointerdown", () => { (window as unknown as Record<string, number>).__down++; }); });
      const box = (await btn.boundingBox())!;
      expect(box.width, `${key}@${font || 16}: width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${key}@${font || 16}: height`).toBeGreaterThanOrEqual(44);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      expect(await page.evaluate(() => (window as unknown as Record<string, number>).__down), `${key}@${font || 16}: the tap reached the control`).toBeGreaterThanOrEqual(1);
      if (key === "hold") await shot(page, `kf01-touch-1024x768-${font || 16}px`);
      await page.context().close();
    }
    // Spacing: the three are at least 8px apart (no accidental neighbour tap).
    const page = await open("held-by-me", { width: 1024, height: 768 }, { touch: true });
    const rects = await page.evaluate(() => [/Next cue/i, /Previous/i, /\bHold\b/i].map((re) => { const b = [...document.querySelectorAll("button")].find((x) => re.test((x.getAttribute("aria-label") ?? "") + " " + x.textContent) && x.getBoundingClientRect().width > 0)!; const r = b.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }));
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], b = rects[j]; const gapX = Math.max(b.l - a.r, a.l - b.r), gapY = Math.max(b.t - a.b, a.t - b.b); expect(Math.max(gapX, gapY), `controls ${i} and ${j} are 8px or more apart`).toBeGreaterThanOrEqual(8); }
    await page.context().close();
  }, 240_000);
  it("open panels: every disclosure in the page opened at once at 1280x800 and at 1024x768 with 150% text: the transport does not move, nothing overflows sideways, controls stay reachable", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h, font] of [[1280, 800, 0], [1024, 768, 24]] as const) {
      const page = await open("held-by-me", { width: w, height: h });
      if (font) await enlarge(page, font);
      const before = await geometry(page, authorityOf("held-by-me"));
      const opened = await page.evaluate(() => { let n = 0; document.querySelectorAll("details:not([open])").forEach((d) => { (d as HTMLDetailsElement).open = true; n++; }); document.querySelectorAll("button[aria-expanded=false]").forEach((b) => { if (!b.closest("[data-shell-header]")) { (b as HTMLButtonElement).click(); n++; } }); return n; }); // the header's own menus and the clock popover are overlays, not panels of the page; they are covered by their own suites
      await page.waitForTimeout(500);
      const after = await geometry(page, authorityOf("held-by-me"));
      if (!font) for (let i = 0; i < before.length; i++) if (before[i].found && after[i].found) expect((after[i] as { t: number }).t, `${w}x${h}: ${before[i].src} did not move when panels opened (${opened} opened)`).toBe((before[i] as { t: number }).t);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${w}x${h}@${font || 16}: no sideways overflow with panels open`).toBeLessThanOrEqual(w);
      await shot(page, `kf01-panels-open-${w}x${h}-${font || 16}px`);
      await reachable(page, "held-by-me", `panels open ${w}x${h}@${font || 16}px`, w);
      await page.context().close();
    }
  }, 240_000);
});
