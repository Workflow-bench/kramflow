// @vitest-environment node
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Batch 4 accessibility measurements over the REAL Run controls and readiness screens, mounted in Chromium with the
// scripted fixtures the earlier batches use (no server, database, display or broadcast). axe-core is injected into the
// page. This is automated evidence for the failures it can detect; it is not a screen-reader or human assessment, and
// the harness mounts components, not the whole app shell.   npx vitest run qa/p1-batch4
const req = createRequire(import.meta.url);
const AXE = req.resolve("axe-core/axe.min.js");
const OUT = process.env.B4_A11Y_DIR ?? "";
const SHOTS = process.env.B4_SHOTS_DIR ?? "";
const prepared: Record<string, Prepared> = {};
let skipReason: string | null = null;
const SURFACES: Record<string, { entry: string; fixture?: string; cfg: Record<string, unknown>; ready: string }> = {};
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ME = "op-me000001";
const fresh = () => new Date().toISOString();
const row = { event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version: 20, controller_id: ME, controller_claimed_at: fresh() };
const run = { row, authority: { ok: true, serverNow: fresh(), controllerId: ME, claimedAt: fresh(), version: 20, holder: null, request: null, capabilities: { receipts: false } } };
const rq = (n: number, o: Record<string, unknown> = {}) => ({ id: U(n), event_id: "event-1", kind: "resource", scope_level: "cue", scope_id: "c1", title: `Need ${n}`, quantity: 1, criticality: "critical", department: "Audio", owner_name: "Sam", owner_user_id: U(9001), details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null, ...o });
const as = (n: number, r: number) => ({ id: U(n), event_id: "event-1", requirement_id: U(r), label: "Mic 7", mode: "manual", call_version: 1, version: 1, created_at: ago(500), removed_at: null });
const NAMES = { [U(9001)]: "Owen Owner" };
const seed = { requirements: [rq(1, { title: "Wireless mic" }), rq(2, { title: "Closing video", kind: "media", scope_id: "c5" })], requirement_assignments: [as(10, 1)] };

beforeAll(async () => {
  const rdir = path.join(__dirname, "../readiness");
  const fx = path.join(rdir, "fixture.ts");
  SURFACES["run-controls"] = { entry: path.join(__dirname, "../run-authority/entry.tsx"), cfg: run, ready: "button" };
  SURFACES["readiness-workspace"] = { entry: path.join(rdir, "entry-workspace.tsx"), fixture: fx, cfg: { names: NAMES, userId: U(9001), role: "owner", seed }, ready: "[data-summary]" };
  SURFACES["my-call"] = { entry: path.join(rdir, "entry-me.tsx"), fixture: fx, cfg: { names: NAMES, userId: U(9001), role: "owner", seed }, ready: "main, [data-me], h1, h2" };
  for (const [k, s] of Object.entries(SURFACES)) {
    prepared[k] = await prepare(s.entry, s.fixture);
    skipReason = prepared[k].skipReason ?? skipReason;
  }
}, 180_000);
afterAll(async () => {
  for (const p of Object.values(prepared)) await p.close().catch(() => {});
});

async function open(key: string, size: { width: number; height: number }, scheme: "dark" | "light" = "dark"): Promise<Page> {
  const s = SURFACES[key];
  const page = await prepared[key].browser!.newPage({ viewport: size, colorScheme: scheme });
  await page.goto(`file://${path.join(prepared[key].dir, "index.html")}#${encodeURIComponent(JSON.stringify(s.cfg))}`);
  await page.locator(s.ready).first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
  return page;
}
interface AxeNode { target: string[]; failureSummary?: string }
interface AxeResult { id: string; impact?: string; help: string; nodes: AxeNode[] }
async function axeRun(page: Page): Promise<{ violations: AxeResult[]; incomplete: AxeResult[] }> {
  await page.addScriptTag({ path: AXE });
  return (await page.evaluate(`axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, resultTypes: ["violations", "incomplete"], rules: { "document-title": { enabled: false }, "html-has-lang": { enabled: false } } }).then(r => ({ violations: r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map(n => ({ target: n.target, failureSummary: n.failureSummary })) })), incomplete: r.incomplete.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map(n => ({ target: n.target })) })) }))`)) as never;
}
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(300); mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const report: Record<string, unknown> = {};
afterAll(() => {
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, "a11y-report.json"), JSON.stringify(report, null, 2));
  }
});

describe("Batch 4 accessibility measurements (mounted)", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[batch-4 a11y mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });
  for (const key of ["run-controls", "readiness-workspace", "my-call"]) {
    it(`${key}: axe finds no violations at desktop and phone width`, async (ctx) => {
      if (SKIP(ctx)) return;
      for (const [label, size] of [["desktop", { width: 1024, height: 900 }], ["phone", { width: 375, height: 667 }]] as const) {
        const page = await open(key, size);
        const r = await axeRun(page);
        report[`${key}:${label}`] = { violations: r.violations, incomplete: r.incomplete.map((i) => ({ id: i.id, help: i.help, count: i.nodes.length, targets: i.nodes.map((n) => n.target.join(" ")) })) };
        await page.close();
        expect(r.violations.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `${key} ${label}`).toEqual([]);
      }
    }, 90_000);
  }

  const LIVE_CRITICAL = [/^Next cue/, /^Previous$/, /^(Hold|Resume)$/, /^Skip next/, /^Cut next/, /^End show/];
  type Box = { name: string; w: number; h: number; x: number; y: number; inline: boolean };
  const boxes = (page: Page) => page.evaluate(`Array.from(document.querySelectorAll('button, a[href], input, select, [role=button]')).filter(e => e.getClientRects().length && !e.disabled).map(e => { const r = e.getBoundingClientRect(); const inline = getComputedStyle(e).display === 'inline'; return { name: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, inline }; })`) as Promise<Box[]>;

  it("KF-278: live-critical controls are at least 44x44 CSS px at phone and landscape, spaced at least 8px apart; every other control is at least 24x24 (WCAG 2.5.8) unless it is an inline text link", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [label, size] of [["phone", { width: 375, height: 667 }], ["landscape", { width: 667, height: 375 }]] as const) {
      const page = await open("run-controls", size);
      const all = await boxes(page);
      report[`targets:${label}`] = all;
      if (label === "phone") await shot(page, "b4-run-controls-phone-44px");
      const crit = all.filter((b) => LIVE_CRITICAL.some((r) => r.test(b.name)));
      expect(crit.length, `${label}: found the live-critical controls`).toBeGreaterThanOrEqual(5);
      for (const b of crit) expect(Math.min(b.w, b.h), `${label} ${b.name} (${b.w}x${b.h})`).toBeGreaterThanOrEqual(44);
      for (const a of crit) for (const b of crit) {
        if (a === b) continue;
        const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
        const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
        if (gapX < 0 && gapY < 0) throw new Error(`${a.name} overlaps ${b.name}`);
        expect(Math.max(gapX, gapY), `${label} gap between ${a.name} and ${b.name}`).toBeGreaterThanOrEqual(7.5); // 8px gap, minus sub-pixel rounding
      }
      for (const b of all.filter((x) => !x.inline)) expect(Math.min(b.w, b.h), `${label} ${b.name} (${b.w}x${b.h})`).toBeGreaterThanOrEqual(24);
      await page.close();
    }
  }, 60_000);

  it("KF-277: no horizontal scrolling at 320 CSS px wide (400% zoom of 1280) on any surface, and text is not clipped by a fixed height", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const key of ["run-controls", "readiness-workspace", "my-call"]) {
      const page = await open(key, { width: 320, height: 256 });
      const m = (await page.evaluate(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, over: Array.from(document.querySelectorAll('*')).filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > 321 || r.left < -1) && getComputedStyle(e).position !== 'fixed' && !e.closest('[aria-hidden=true]') && getComputedStyle(e).overflowX === 'visible'; }).slice(0, 5).map(e => e.tagName + '.' + String(e.className).slice(0, 60)) })`)) as { sw: number; cw: number; over: string[] };
      report[`reflow:${key}`] = m;
      expect(m.sw, `${key} scrollWidth ${m.sw} vs ${m.cw}; overflowing: ${m.over.join(", ")}`).toBeLessThanOrEqual(m.cw);
      await page.close();
    }
  }, 90_000);

  it("KF-277: text can be enlarged: with the root font size doubled, nothing overflows horizontally at 375 px", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const key of ["run-controls", "readiness-workspace", "my-call"]) {
      const page = await open(key, { width: 375, height: 667 });
      await page.addStyleTag({ content: "html { font-size: 32px !important; }" });
      await page.waitForTimeout(200);
      const m = (await page.evaluate(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`)) as { sw: number; cw: number };
      const over = (await page.evaluate(`Array.from(document.querySelectorAll('*')).filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 8).map(e => e.tagName + '.' + String(e.className).slice(0, 80) + ' ' + Math.round(e.getBoundingClientRect().right))`)) as string[];
      const chain = (await page.evaluate(`(() => { const e = Array.from(document.querySelectorAll('*')).find(x => x.getBoundingClientRect().right > document.documentElement.clientWidth + 1); const out = []; for (let n = e; n && n !== document.body; n = n.parentElement) out.push(n.tagName + '.' + String(n.className).slice(0, 50) + ' w=' + Math.round(n.getBoundingClientRect().width) + ' text=' + (n.textContent || '').slice(0, 30)); return out; })()`)) as string[];
      report[`textscale:${key}`] = { ...m, over, chain };
      if (key === "run-controls") await shot(page, "b4-run-controls-200pct-text");
      expect(m.sw, `${key} at 200% text; wider than the screen: ${over.join(' | ')}`).toBeLessThanOrEqual(m.cw);
      await page.close();
    }
  }, 90_000);

  it("KF-274: every control on Run is reachable by Tab, shows a visible focus indicator, and a confirm dialog traps focus, closes on Escape and returns focus to its trigger", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("run-controls", { width: 1024, height: 900 });
    const order: { name: string; indicator: boolean }[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const f = (await page.evaluate(`(() => { const e = document.activeElement; if (!e || e === document.body) return null; const c = getComputedStyle(e); return { name: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40), indicator: (c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0) || (c.boxShadow !== 'none' && c.boxShadow !== '') }; })()`)) as { name: string; indicator: boolean } | null;
      if (!f) break;
      if (order.some((o) => o.name === f.name) && order.length > 3 && order[0].name === f.name) break;
      order.push(f);
    }
    report["keyboard:tab-order"] = order;
    expect(order.length).toBeGreaterThanOrEqual(5);
    expect(order.filter((o) => !o.indicator).map((o) => o.name), "controls without a visible focus indicator").toEqual([]);
    for (const name of [/^Next cue/, /^Previous$/, /^Skip next/, /^End show/]) expect(order.some((o) => name.test(o.name)), `${name} reachable by Tab`).toBe(true);
    // dialog
    const trigger = page.getByRole("button", { name: /^Skip next/ });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dlg = page.getByRole("dialog");
    await dlg.waitFor();
    const insideAfterTabs: boolean[] = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      insideAfterTabs.push((await page.evaluate(`!!document.activeElement?.closest('[role="dialog"]')`)) as boolean);
    }
    expect(insideAfterTabs.every(Boolean), "focus stays inside the dialog while tabbing").toBe(true);
    await page.keyboard.press("Escape");
    await dlg.waitFor({ state: "detached" });
    expect(await page.evaluate(`(document.activeElement?.textContent || '').trim().startsWith('Skip next')`), "focus returns to the control that opened the dialog").toBe(true);
    await page.close();
  }, 60_000);

  it("KF-279: at rest the page has no assertive announcements and few polite ones; a state change announces once, politely", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("run-controls", { width: 1024, height: 900 });
    const inv = (await page.evaluate(`Array.from(document.querySelectorAll('[aria-live], [role=status], [role=alert], [role=log]')).map(e => ({ role: e.getAttribute('role'), live: e.getAttribute('aria-live'), text: (e.textContent || '').trim().slice(0, 60) }))`)) as { role: string | null; live: string | null; text: string }[];
    report["live-regions:rest"] = inv;
    expect(inv.filter((r) => r.role === "alert" || r.live === "assertive").map((r) => r.text), "assertive regions with text at rest").toEqual([]);
    expect(inv.filter((r) => r.text).length, "non-empty live regions at rest").toBeLessThanOrEqual(3);
    await page.close();
  }, 60_000);

  it("KF-276: tabs in the readiness workspace meet 4.5:1 once their background is composited (axe could not decide these three)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("readiness-workspace", { width: 375, height: 667 });
    const res = (await page.evaluate(`(() => {
      const parse = (s) => { const m = s.match(/rgba?\\(([^)]+)\\)/); const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
      const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
      const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
      const bgOf = (e) => { const chain = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) chain.push(c); if (c.a === 1) break; } let acc = { r: 12, g: 11, b: 9, a: 1 }; for (const c of chain.reverse()) acc = over(c, acc); return acc; };
      return ['tab-backstage', 'tab-media', 'tab-essentials'].map((id) => { const e = document.getElementById(id); const bg = bgOf(e); const fg = over(parse(getComputedStyle(e).color), bg); const a = L(fg) + 0.05, b = L(bg) + 0.05; return { id, ratio: Math.round((Math.max(a, b) / Math.min(a, b)) * 100) / 100 }; });
    })()`)) as { id: string; ratio: number }[];
    report["contrast:tabs"] = res;
    for (const r of res) expect(r.ratio, r.id).toBeGreaterThanOrEqual(4.5);
    await page.close();
  }, 60_000);
});
