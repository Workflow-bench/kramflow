// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// KF-006/007/008/354/355: the real Help view in Chromium. It writes nothing and contacts no one; the test also proves that by watching for any network request.
const SHOTS = process.env.R2_SHOTS_DIR ?? "";
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-help.tsx"), path.join(__dirname, "help-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const open = async (size = { width: 1024, height: 800 }): Promise<Page> => { const page = await browser!.newPage({ viewport: size }); await page.goto(`file://${path.join(prepared.dir, "index.html")}#{}`); await page.locator("[data-help]").waitFor(); return page; };
const shot = async (p: Page, n: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${n}.png`) }); };

describe("Help", () => {
  it("Try it: each situation changes the outcome and says who resolves it; switching role shows a short introduction; nothing is requested over the network", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const requests: string[] = [];
    page.on("request", (r) => { if (!r.url().startsWith("file:")) requests.push(r.url()); });
    await expect(page.locator("[data-demo-outcome]")).toContainText("nobody named to present");
    await page.getByRole("button", { name: "A file is late" }).click();
    await expect(page.locator("[data-demo-outcome]")).toContainText("has not been approved");
    await expect(page.locator("[data-demo-outcome]")).toContainText("Who resolves it");
    await page.getByRole("button", { name: "A cue changes" }).click();
    await expect(page.locator("[data-demo-outcome]")).toContainText("moves from 09:25 to 09:30");
    await page.getByRole("button", { name: "I call the show" }).click();
    await expect(page.locator('[data-role-intro="caller"]')).toContainText("handover brief");
    expect(await page.locator('[data-role-intro] li').count()).toBeLessThanOrEqual(4);
    expect(requests).toEqual([]);
    await shot(page, "r2-help-try-1024x800");
  });
  it("Bring a plan in: sample downloads (CSV and Excel), mapping help with stated confidence, an unmapped column and a missing cue-name column are said out loud", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Bring a plan in" }).click();
    const d1 = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download a sample (CSV)" }).click();
    expect((await d1).suggestedFilename()).toBe("kramflow-sample-cue-sheet.csv");
    const d2 = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download a sample (Excel)" }).click();
    expect((await d2).suggestedFilename()).toBe("kramflow-sample-cue-sheet.xlsx");
    await page.getByLabel(/Paste the first row/).fill("Cue No, Start, Length, Vibes");
    const m = page.locator("[data-mapping]");
    await expect(m).toContainText("Cue No");
    await expect(m.locator('[data-confidence="likely"]').first()).toBeVisible();
    await expect(m.locator('[data-confidence="none"]')).toContainText("Vibes");
    await expect(m.getByRole("alert")).toContainText("needs a column that names each cue");
    await shot(page, "r2-help-bring-1024x800");
  });
  it("Rehearse first: the steps, the not-live link, and message text that is copied, never sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Rehearse first" }).click();
    await expect(page.locator("main, body")).toContainText("Import into a NEW event");
    await expect(page.locator("[data-assist]")).toContainText("no one has been contacted");
    await page.getByRole("button", { name: "Copy the message" }).click();
    await expect(page.getByRole("status")).toContainText(/Nothing was sent|Select the text and copy it/); // headless Chromium has no clipboard grant for file pages: the honest fallback is shown
  });
  it("What it does and doesn't do: the honest limits are in the product", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "What it does and doesn't do" }).click();
    const b = page.locator("[data-boundaries]");
    await expect(b).toContainText("NOT been drilled");
    await expect(b).toContainText("never queued");
    await expect(b).toContainText("none is connected to a real provider today");
  });
  it("keyboard: the topic buttons are the first stops in order and operate with Enter and Space", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) { await page.keyboard.press("Tab"); seen.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "")); }
    expect(seen).toEqual(["Try it", "Bring a plan in", "Rehearse first", "What it does and doesn't do"]);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Rehearse first" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Rehearse first" })).toHaveAttribute("aria-pressed", "true");
  });
  for (const [w, h] of [[390, 844], [1024, 600], [1200, 750]] as const) it(`no horizontal scroll at ${w}x${h} with 200% text on every topic, with a long pasted header`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ width: w, height: h });
    for (const t of ["Try it", "Bring a plan in", "Rehearse first", "What it does and doesn't do"]) {
      await page.getByRole("button", { name: t }).click();
      if (t === "Bring a plan in") await page.getByLabel(/Paste the first row/).fill(`${"UnbrokenColumnName".repeat(9)}, Start, Title`);
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), t).toBeLessThanOrEqual(1);
    }
    if (w === 390) await shot(page, "r2-help-390x844-200pct");
  });
});
