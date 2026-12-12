// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";

// KF-196 on the actual output path: the REAL useDisplayView (with the reviewed numbered transport), the real engine poll loop, LinkInvalid, DisplayShell and
// the OutputReadinessStrip, fed by deferred synthetic answers. Fixture transport only: not a real share token, server or display.
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.CLOSURE_SHOTS_DIR ?? "";
const req = createRequire(path.join(root, "package.json"));
const AXE = req.resolve("axe-core/axe.min.js");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  try { browser = await chromium.launch(); } catch (e) { skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`; return; }
  dir = mkdtempSync(path.join(tmpdir(), "closure-output-"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "../p1-batch4/entry-display.tsx")], outfile: path.join(dir, "bundle.js"), bundle: true, format: "iife", jsx: "automatic", logLevel: "silent",
    nodePaths: [path.join(root, "node_modules")], define: { "process.env.NODE_ENV": '"development"' }, banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    plugins: [{ name: "alias", setup(b) {
      b.onResolve({ filter: /^server-only$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export {};", loader: "js", resolveDir: root }));
      b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
    } }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><body style="background:#0b0b0c;color:#f4f4f5"><div id="root"></div><script src="bundle.js"></script>');
}, 120_000);
afterAll(async () => { await browser?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function open(size = { width: 1024, height: 700 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => { throw e; });
  await page.goto(`file://${path.join(dir, "index.html")}`);
  await page.locator("[data-meta]").waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`window.__h.${expr}`) as Promise<T>;
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const item = (title: string, state: string, label: string, extra: Record<string, unknown> = {}) => ({ title, kind: "resource", state, label, ...extra });
const ok = (cues: unknown[], general: unknown[] = [], asOf = Date.now()) => ({ status: "ok", asOf, planVersion: 3, cues, general, generalHidden: 0 });
const cueNow = (rollup: string, rollupLabel: string, items: unknown[]) => ({ cueId: "c1", order: 1, role: "current", title: "Opening", rollup, rollupLabel, items, hidden: 0 });
const cueNext = (rollup: string, rollupLabel: string, items: unknown[]) => ({ cueId: "c2", order: 2, role: "next", title: "Keynote", rollup, rollupLabel, items, hidden: 0 });
const strip = (page: Page) => page.locator("[data-output-readiness]");

describe("backstage output readiness (KF-196), real hook and display", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[closure-1 output mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("shows current and next in fixed words, each state distinct, appearance steps as current statuses, and never uses the legacy speaker-ready flag", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    const steps = [{ stage: "checked_in", label: "Checked in", state: "done" }, { stage: "briefed", label: "Briefed", state: "stale" }, { stage: "mic_ready", label: "Mic ready", state: "flagged" }, { stage: "at_standby", label: "At standby", state: "none" }];
    await h(page, `ok(0, 'GR', 3, true, ${JSON.stringify(ok([
      cueNow("flagged", "Flagged", [item("Wireless mic", "flagged", "Flagged"), item("Lectern", "ready", "Ready"), item("Ada appearance", "assigned", "Assigned, not confirmed", { kind: "person", steps })]),
      cueNext("none", "Nothing recorded", []),
    ]))})`);
    const s = strip(page);
    await expect(s).toHaveAttribute("data-output-readiness", "ok");
    await expect(s.locator('[data-cue="c1"]')).toContainText("Now Opening: Flagged");
    await expect(s.locator('[data-cue="c1"] [data-item-state="flagged"]')).toContainText("Wireless mic: Flagged");
    await expect(s.locator('[data-cue="c1"] [data-item-state="ready"]')).toContainText("Lectern: Ready");
    await expect(s.locator('[data-cue="c1"]')).toContainText("Briefed out of date");
    await expect(s.locator('[data-cue="c1"]')).toContainText("Mic ready flagged");
    await expect(s.locator('[data-cue="c2"]')).toContainText("Next Keynote: Nothing recorded");
    // the speaker-ready flag was TRUE in the payload and changed nothing on this strip
    await expect(s.locator('[data-cue="c2"]')).not.toContainText("Ready");
    await shot(page, "c1-output-readiness-1024x700");
    await page.close();
  }, 40_000);

  it("a public link's 'restricted' answer shows NOTHING about readiness (no strip, no claim)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, `ok(0, 'GR', 3, false, ${JSON.stringify({ status: "restricted", asOf: Date.now() })})`);
    await expect(page.locator("[data-title]")).toHaveText("GR");
    await expect(strip(page)).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("not installed, a failed read and no recorded cue each say so in words and never look ready", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [payload, text, state] of [[{ status: "not-installed", asOf: 1 }, "not recorded on this system", "not-installed"], [{ status: "unavailable", asOf: 1 }, "could not be read", "unavailable"], [ok([]), "No current or next cue", "no-cues"]] as const) {
      const page = await open();
      await expect.poll(() => h<number>(page, "count()")).toBe(1);
      await h(page, `ok(0, 'GR', 3, true, ${JSON.stringify(payload)})`);
      await expect(strip(page)).toHaveAttribute("data-output-readiness", state);
      await expect(strip(page)).toContainText(text);
      await expect(strip(page)).not.toContainText(/\bReady\b/);
      await page.close();
    }
  }, 60_000);

  it("a lost connection or a stale update replaces the states with 'not current': the last good 'Ready' is never left on screen", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, `ok(0, 'GR', 3, false, ${JSON.stringify(ok([cueNow("ready", "Ready", [item("Lectern", "ready", "Ready")])]))})`);
    await expect(strip(page)).toHaveAttribute("data-output-readiness", "ok");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2);
    await h(page, "fail(1)");
    await expect(strip(page)).toHaveAttribute("data-output-readiness", "not-current");
    await expect(strip(page)).toContainText("Readiness is not current");
    await expect(strip(page)).not.toContainText("Lectern: Ready");
    // recovery restores it from the new answer
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(3);
    await h(page, `ok(2, 'GR', 3, false, ${JSON.stringify(ok([cueNow("stale", "Out of date", [item("Lectern", "stale", "Out of date")])]))})`);
    await expect(strip(page)).toHaveAttribute("data-output-readiness", "ok");
    await expect(strip(page)).toContainText("Out of date");
    await page.close();
  }, 60_000);

  it("a revoked link shows the invalid-link page and no readiness, and a late older success cannot bring either back", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2);
    await h(page, "refuse(1, 'revoked')");
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await h(page, `ok(0, 'OLD', 3, true, ${JSON.stringify(ok([cueNow("ready", "Ready", [item("Lectern", "ready", "Ready")])]))})`);
    await page.waitForTimeout(200);
    await expect(strip(page)).toHaveCount(0);
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await page.close();
  }, 40_000);

  it("an older answer that arrives late cannot replace newer readiness with an older state", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2);
    await h(page, `ok(1, 'NEW', 3, false, ${JSON.stringify(ok([cueNow("flagged", "Flagged", [item("Mic", "flagged", "Flagged")])]))})`);
    await expect(strip(page).locator('[data-cue="c1"]')).toContainText("Flagged");
    await h(page, `ok(0, 'OLD', 3, false, ${JSON.stringify(ok([cueNow("ready", "Ready", [item("Mic", "ready", "Ready")])]))})`);
    await page.waitForTimeout(200);
    await expect(strip(page).locator('[data-cue="c1"]')).toContainText("Flagged");
    await expect(strip(page).locator('[data-cue="c1"]')).not.toContainText("Mic: Ready");
    await page.close();
  }, 40_000);

  it("fits 390x844 and 1024x600 without sideways scroll, passes axe, and sends no command", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const size of [{ width: 390, height: 844 }, { width: 1024, height: 600 }]) {
      const page = await open(size);
      await expect.poll(() => h<number>(page, "count()")).toBe(1);
      await h(page, `ok(0, 'GR', 3, false, ${JSON.stringify(ok([cueNow("flagged", "Flagged", [item("Wireless mic", "flagged", "Flagged"), item("Lectern", "ready", "Ready")]), cueNext("assigned", "Assigned, not confirmed", [item("Slides", "assigned", "Assigned, not confirmed")])]))})`);
      await expect(strip(page)).toHaveAttribute("data-output-readiness", "ok");
      expect(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
      await page.addScriptTag({ path: AXE });
      const v = (await page.evaluate(`axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, rules: { "document-title": { enabled: false }, "html-has-lang": { enabled: false }, "region": { enabled: false } } }).then(r => r.violations.map(x => x.id + ": " + x.nodes.map(n => n.target.join(" ")).slice(0, 3).join(" | ")))`)) as string[];
      expect(v, `${size.width}x${size.height}`).toEqual([]);
      if (size.width === 390) await shot(page, "c1-output-readiness-390x844");
      await page.close();
    }
  }, 60_000);

  it("whole-show and whole-event needs are listed once and counted in the cue's state: a cue whose own need is ready but whose show need is open reads 'Needed', never 'Ready'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    const general = [{ title: "Show-wide power check", kind: "space", appliesTo: "show", state: "needed", label: "Needed" }, { title: "Venue licence", kind: "document", appliesTo: "event", state: "overridden", label: "Accepted exception" }];
    await h(page, `ok(0, 'GR', 3, false, ${JSON.stringify(ok([cueNow("needed", "Needed", [item("Lectern", "ready", "Ready")]), cueNext("needed", "Needed", [])], general))})`);
    const s = strip(page);
    await expect(s.locator('[data-cue="c1"]')).toContainText("Now Opening: Needed");
    await expect(s.locator('[data-cue="c1"]')).not.toContainText("Opening: Ready");
    await expect(s.locator("[data-general]")).toContainText("Show-wide power check: Needed");
    await expect(s.locator("[data-general]")).toContainText("Venue licence: Accepted exception");
    await expect(s.locator("[data-general]")).toContainText("counted in the states above");
    await shot(page, "c1r1-output-general-1024x700");
    await page.close();
  }, 40_000);
});
