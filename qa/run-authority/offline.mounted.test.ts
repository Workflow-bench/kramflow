// @vitest-environment node
import path from "node:path";
import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "./build";

// F1 (Remote acceptance correction), mounted: the ACTUAL Run controls and the ACTUAL Remote page, with the real shared store and command
// client, in real Chromium, under real browser offline emulation. Transport is the scripted in-page fixture (no database, no server).
// Browser-known offline must stop live commands at once (disabled, stop notice, and a press forced past `disabled` sends nothing);
// browser online must not release them until the validated read has been applied.
vi.setConfig({ testTimeout: 90_000 });
let run: Prepared, remote: Prepared;
beforeAll(async () => {
  const root = path.resolve(__dirname, "../..");
  run = await prepare(path.join(root, "qa/run-authority/entry.tsx"), path.join(root, "qa/run-authority/fixture.ts"));
  remote = await prepare(path.join(root, "qa/remote/entry.tsx"), path.join(root, "qa/run-authority/fixture.ts"));
}, 180_000);
afterAll(async () => { await run?.close().catch(() => {}); await remote?.close().catch(() => {}); }, 60_000);
const SKIP = (ctx: { skip: () => void }) => (run?.skipReason || remote?.skipReason) && ctx.skip();

const SURFACES = [["Run", () => run], ["Remote", () => remote]] as const;
const ME = "op-me000001";
const cfgFor = () => {
  const now = new Date().toISOString();
  return { row: { controller_id: ME, controller_claimed_at: now, progress_by_session: { "session-a": { currentOrder: 2, startedAt: now } } }, authority: { ok: true, serverNow: now, controllerId: ME, claimedAt: now, version: 20, holder: null, request: null, capabilities: { receipts: false } } };
};
async function open(app: Prepared, opts: { offline?: boolean } = {}): Promise<{ page: Page; ctx: BrowserContext }> {
  const browser = app.browser as Browser;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, offline: !!opts.offline });
  const page = await ctx.newPage();
  await page.goto(`file://${path.join(app.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfgFor()))}`);
  return { page, ctx };
}
const nextBtn = (p: Page) => p.getByRole("button", { name: /^Next cue/ }).first();
const patches = (p: Page) => p.evaluate(() => ((window as unknown as { __h: { calls(): { method: string; body?: { action?: string } }[] } }).__h.calls()).filter((c) => c.method === "PATCH").map((c) => c.body?.action));
const reads = (p: Page) => p.evaluate(() => (window as unknown as { __h: { reads(): number } }).__h.reads());
const script = (p: Page, modes: string[]) => p.evaluate((m) => (window as unknown as { __h: { scriptReads(x: string[]): void } }).__h.scriptReads(m), modes);
// A press forced past `disabled` (what devtools can do). The node's own state is put back afterwards, so later assertions about whether
// the SCREEN enables it are not fooled by this test's own edit (React does not rewrite an attribute whose prop did not change).
const forcePress = (p: Page) => nextBtn(p).evaluate((b) => { const el = b as HTMLButtonElement; const was = el.disabled; el.disabled = false; el.click(); el.disabled = was; });
const STOP = /live commands are stopped|offline|reconnecting/i;

for (const [kind, get] of SURFACES) {
  describe(`${kind}: browser-known offline`, () => {
    it("offline right after a healthy view: controls disabled, stop notice shown, last view kept, and a press forced past disabled sends nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const { page, ctx: bc } = await open(get());
      await expect(nextBtn(page)).toBeEnabled();
      await bc.setOffline(true);
      expect(await page.evaluate(() => navigator.onLine)).toBe(false);
      await expect(nextBtn(page)).toBeDisabled({ timeout: 3000 });
      await expect(page.locator("body")).toContainText(STOP);
      await expect(nextBtn(page)).toHaveAttribute("aria-label", /Cue 3/); // the last good view stays (the button still names the next cue)
      await forcePress(page);
      await page.waitForTimeout(400);
      expect(await patches(page)).toEqual([]);
      await bc.close();
    });

    it("offline before the screen mounted: stopped from the first paint, a forced press sends nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const { page, ctx: bc } = await open(get(), { offline: true });
      expect(await page.evaluate(() => navigator.onLine)).toBe(false);
      await expect(nextBtn(page)).toBeDisabled({ timeout: 5000 });
      await expect(page.locator("body")).toContainText(STOP);
      await forcePress(page);
      await page.waitForTimeout(400);
      expect(await patches(page)).toEqual([]);
      await bc.close();
    });

    it("back online with a read that HANGS: still stopped; nothing sent, nothing replayed", async (ctx) => {
      if (SKIP(ctx)) return;
      const { page, ctx: bc } = await open(get());
      await expect(nextBtn(page)).toBeEnabled();
      await bc.setOffline(true);
      await expect(nextBtn(page)).toBeDisabled({ timeout: 3000 });
      await forcePress(page); // refused while offline; must not be remembered
      await script(page, ["hang"]);
      await bc.setOffline(false);
      await page.waitForTimeout(3500);
      await expect(nextBtn(page)).toBeDisabled();
      await forcePress(page);
      await page.waitForTimeout(400);
      expect(await patches(page)).toEqual([]);
      await bc.close();
    });

    it("back online: a FAILED read and then an OLDER read keep it stopped; the next fresh read releases it; reconnecting replays nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const { page, ctx: bc } = await open(get());
      await expect(nextBtn(page)).toBeEnabled();
      await bc.setOffline(true);
      await expect(nextBtn(page)).toBeDisabled({ timeout: 3000 });
      await forcePress(page);
      const before = await reads(page);
      await script(page, ["fail", "stale", "ok"]);
      await bc.setOffline(false);
      // read 1 FAILS: still stopped
      await expect.poll(() => reads(page), { timeout: 5000 }).toBeGreaterThanOrEqual(before + 1);
      await expect(nextBtn(page)).toBeDisabled();
      // read 2 is an OLDER copy of the show (after the first backoff step): served, but it must not release the stop
      await expect.poll(() => reads(page), { timeout: 8000 }).toBeGreaterThanOrEqual(before + 2);
      await expect(nextBtn(page)).toBeDisabled();
      // read 3 is fresh (after the second backoff step): only now is it released
      await expect(nextBtn(page)).toBeEnabled({ timeout: 15_000 });
      expect(await reads(page)).toBe(before + 3);
      expect(await patches(page)).toEqual([]); // nothing was replayed by recovering
      await nextBtn(page).click();
      await page.waitForTimeout(500);
      expect(await patches(page)).toEqual(["next"]); // an explicit press now goes out exactly once
      await bc.close();
    });

    it("repeated flapping starts no storm of reads and never releases early", async (ctx) => {
      if (SKIP(ctx)) return;
      const { page, ctx: bc } = await open(get());
      await expect(nextBtn(page)).toBeEnabled();
      const before = await reads(page);
      await script(page, ["hang"]);
      for (let i = 0; i < 6; i++) { await bc.setOffline(true); await bc.setOffline(false); }
      await bc.setOffline(true);
      await expect(nextBtn(page)).toBeDisabled({ timeout: 3000 });
      await bc.setOffline(false);
      await page.waitForTimeout(2500);
      const during = (await reads(page)) - before;
      expect(during).toBeLessThanOrEqual(3);
      await forcePress(page);
      await page.waitForTimeout(300);
      expect(await patches(page)).toEqual([]);
      await bc.close();
    });

    it("two independent browser contexts: one going offline does not stop the other", async (ctx) => {
      if (SKIP(ctx)) return;
      const a = await open(get());
      const b = await open(get());
      await expect(nextBtn(a.page)).toBeEnabled();
      await expect(nextBtn(b.page)).toBeEnabled();
      await a.ctx.setOffline(true);
      await expect(nextBtn(a.page)).toBeDisabled({ timeout: 3000 });
      await expect(nextBtn(b.page)).toBeEnabled();
      await nextBtn(b.page).click();
      await b.page.waitForTimeout(500);
      expect(await patches(b.page)).toEqual(["next"]);
      expect(await patches(a.page)).toEqual([]);
      await a.ctx.close();
      await b.ctx.close();
    });
  });
}
