// @vitest-environment node
import path from "node:path";
import { type Browser } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { brokenWords } from "../legibility";
import { prepare, type Prepared } from "../run-authority/build";

// Shared frames at 320px: with 200% text, their ordinary words stay whole and the close button stays reachable by keyboard.
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare("../nav/entry-dialog-titles.tsx", path.join(__dirname, "../run-authority/fixture.ts"));
  ({ browser, skipReason } = prepared);
}, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

describe("enlarged text at 320px", () => {
  for (const kind of ["modal", "sheet", "buttons"] as const) for (const zoom of [100, 200]) {
    it(`${kind} at ${zoom}%: words whole, nothing sideways, close reachable`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await browser!.newPage({ viewport: { width: 320, height: 700 } });
      await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ kind }))}`);
      await page.locator("main").waitFor({ state: "attached" });
      await page.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      await page.waitForTimeout(400);
      expect(await brokenWords(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      if (kind !== "buttons") {
        const close = page.getByRole("button", { name: "Close" });
        for (let i = 0; i < 4 && !(await close.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
        await expect(close).toBeFocused();
        const box = (await close.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
      }
      await page.close();
    });
  }
});
