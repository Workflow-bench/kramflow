// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Typed text on the Remote page against browser Back within the app, where beforeunload never fires: one step, several steps at
// once, and presses faster than the page answers. Real Chromium history; the router is a stand-in (entry-back-guard.tsx).
vi.setConfig({ testTimeout: 60_000 });
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-back-guard.tsx"), path.join(__dirname, "../run-authority/fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); }, 60_000);
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001";
async function typed(): Promise<Page> {
  const now = new Date().toISOString();
  const cfg = {
    row: { event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, controller_id: ME, controller_claimed_at: now, progress_by_session: { "session-a": { currentOrder: 2, startedAt: now } } },
    authority: { ok: true, serverNow: now, controllerId: ME, claimedAt: now, version: 20, holder: null, request: null, capabilities: { claim: true } },
  };
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await notes(page).fill("typed, not saved");
  await page.waitForTimeout(200);
  return page;
}
const notes = (p: Page) => p.getByLabel("Stage notes", { exact: true });
const question = (p: Page) => p.getByRole("alertdialog");
const where = (p: Page) => new URL(p.url()).search;

const WAYS = {
  "one Back": (p: Page) => p.evaluate(() => history.back()),
  "two entries at once": (p: Page) => p.evaluate(() => history.go(-2)),
  "three entries at once": (p: Page) => p.evaluate(() => history.go(-3)),
  "two presses at once": (p: Page) => p.evaluate(() => { history.back(); history.back(); }),
};

describe("Remote: browser Back with typed text", () => {
  for (const [name, press] of Object.entries(WAYS)) {
    it(`${name}: the page stays, the text stays, and it asks`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await typed();
      await press(page);
      await expect(question(page)).toContainText("Discard what you typed?");
      await expect(question(page)).toHaveCount(1);
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(notes(page)).toHaveValue("typed, not saved");
      expect(where(page)).toBe("?remote");
      await page.close();
    });
  }
  it("Discard then takes the Back that was asked for, once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await typed();
    await page.evaluate(() => history.back());
    await question(page).getByRole("button", { name: "Discard" }).click();
    await expect.poll(() => where(page)).toBe("?operator");
    await page.close();
  });
  it("text cleared by hand leaves no extra step: one Back leaves", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await typed();
    await notes(page).fill("");
    await page.waitForTimeout(200);
    await page.evaluate(() => history.back());
    await expect.poll(() => where(page)).toBe("?operator");
    await page.close();
  });
});
