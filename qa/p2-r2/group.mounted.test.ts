// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// KF-060/061 in the real CopyDialog: preview first, then one confirm that carries the previewed versions; no partial result is ever claimed.
const SHOTS = process.env.R2_SHOTS_DIR ?? "";
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-group.tsx"), path.join(__dirname, "group-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const open = async (cfg: Record<string, unknown> = {}, size = { width: 1024, height: 800 }): Promise<Page> => { const page = await browser!.newPage({ viewport: size }); await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`); return page; };
type Call = { url: string; method: string; body: Record<string, unknown> };
const log = (p: Page) => p.evaluate(() => (window as unknown as { __h: { log(): Call[] } }).__h.log());
const rows = (p: Page) => p.evaluate(() => (window as unknown as { __h: { programs(): { id: string; session: string; version: number }[] } }).__h.programs());
const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shot = async (p: Page, n: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${n}.png`) }); };
const toMove = async (p: Page) => { await p.getByLabel("Move (cut and paste)").check(); await p.getByLabel("Move into").selectOption("s2"); await p.getByRole("button", { name: "See what will happen" }).click(); await expect(p.locator("[data-group-effect]")).toContainText("Moves 2 cues"); };

describe("group move and delete in the CopyDialog", () => {
  it("move: the preview writes nothing and states effects; confirm sends the previewed versions once; the cues keep their ids; the caller learns the target", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await toMove(page);
    await expect(page.locator("[data-group-effect]")).toContainText("keeping their identities");
    await expect(page.locator("[data-group-effect]")).toContainText("child moves with it"); // dependency effect declared before anything changes
    expect((await log(page)).filter((c) => (c.body as Record<string, unknown>).confirm)).toHaveLength(0);
    expect((await rows(page)).every((r) => r.session === "s1" && r.version === 1)).toBe(true); // preview changed nothing
    await shot(page, "r2-group-move-preview-1024x800");
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByText("Moved to Day 2 Evening. The cues kept their identities.")).toBeVisible();
    const confirm = (await log(page)).filter((c) => c.body.confirm);
    expect(confirm).toHaveLength(1);
    expect(confirm[0].body).toMatchObject({ action: "move", cueIds: ["a", "b"], targetSessionId: "s2", versions: { a: 1, b: 1 }, confirm: true });
    expect((await rows(page)).map((r) => r.session)).toEqual(["s2", "s2"]);
    expect(await page.evaluate(() => (window as unknown as { __copied?: string[] }).__copied)).toEqual(["s2"]);
  });
  it("delete together: preview then confirm; says they can be restored", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByLabel("Delete together").check();
    expect(await page.getByLabel("Move into").count()).toBe(0); // no target to choose for a delete
    await page.getByRole("button", { name: "See what will happen" }).click();
    await expect(page.locator("[data-group-effect]")).toContainText("Deletes 2 cues");
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Deleted together. They are in Deleted cues if you need them back.")).toBeVisible();
    expect((await log(page)).find((c) => c.body.confirm)!.body).toMatchObject({ action: "delete", cueIds: ["a", "b"], versions: { a: 1, b: 1 } });
  });
  it("a cue changed since the preview: the server refuses the WHOLE group, the dialog says nothing moved and shows no success", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ confirm: "conflict" });
    await toMove(page);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Nothing was moved" }).first()).toBeVisible();
    await expect(page.getByText(/Moved to/)).toHaveCount(0);
    expect((await rows(page)).every((r) => r.session === "s1" && r.version === 1)).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __copied?: string[] }).__copied)).toBeUndefined();
  });
  it("the database step is not installed (501): fails closed with its own words; nothing moved; no success", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ confirm: "missing" });
    await toMove(page);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "isn't installed on this database" }).first()).toBeVisible();
    await expect(page.getByText(/Moved to/)).toHaveCount(0);
  });
  it("refused, lost and malformed confirms: never 'Moved', lost/malformed say it is UNKNOWN and nothing is re-sent automatically", async (ctx) => {
    if (SKIP(ctx)) return;
    const refused = await open({ confirm: "refused" });
    await toMove(refused);
    await refused.getByRole("button", { name: "Move", exact: true }).click();
    await expect(refused.getByRole("alert").filter({ hasText: "don't have permission" }).first()).toBeVisible();
    for (const confirm of ["lost", "malformed"]) {
      const page = await open({ confirm });
      await toMove(page);
      await page.getByRole("button", { name: "Move", exact: true }).click();
      await expect(page.getByRole("alert").filter({ hasText: /may or may not have been applied|not known whether/ }).first()).toBeVisible();
      await expect(page.getByText(/Moved to/)).toHaveCount(0);
      await page.waitForTimeout(300);
      expect((await log(page)).filter((c) => c.body.confirm)).toHaveLength(1);
    }
  });
  it("a failed preview is said as 'only a preview'; changing the mode or the target resets to choose so an old preview cannot be confirmed", async (ctx) => {
    if (SKIP(ctx)) return;
    const bad = await open({ preview: "fail" });
    await bad.getByLabel("Move (cut and paste)").check();
    await bad.getByRole("button", { name: "See what will happen" }).click();
    await expect(bad.getByRole("alert")).toContainText("Couldn't check that.");
    const page = await open();
    await toMove(page);
    await page.getByLabel("Move into").selectOption("s1");
    await expect(page.getByRole("button", { name: "Move", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "See what will happen" })).toBeVisible();
  });
  it("keyboard: radios by arrow keys, Enter previews, Escape closes without writing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByLabel("Copy a duplicate").focus();
    await page.keyboard.press("ArrowDown");
    expect(await page.getByLabel("Move (cut and paste)").isChecked()).toBe(true);
    await page.getByRole("button", { name: "See what will happen" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-group-effect]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __closed?: boolean }).__closed)).toBe(true);
    expect((await log(page)).filter((c) => c.body.confirm)).toHaveLength(0);
  });
  for (const [w, h] of [[375, 812], [768, 1024], [1200, 750]] as const) it(`${w}x${h} at 200% text: the dialog fits and Move/Cancel stay reachable`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, { width: w, height: h });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await toMove(page);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Move", exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Move", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await shot(page, `r2-group-${w}x${h}-200pct`);
  });
});
