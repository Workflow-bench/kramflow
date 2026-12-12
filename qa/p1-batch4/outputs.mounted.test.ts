// @vitest-environment node
import { createRequire } from "node:module";
import path from "node:path";
import { type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// The Batch 4 export dialog (preview before download) and share-link preview, mounted in Chromium with scripted answers.
// What is proven: what a person sees and can do on these dialogs. NOT proven: that the real routes return these shapes under
// real roles (the route tests do that over fakes) or that a recipient's screen matches (needs a real display).
const req = createRequire(import.meta.url);
const AXE = req.resolve("axe-core/axe.min.js");
const SHOTS = process.env.B4_SHOTS_DIR ?? "";
let p: Prepared;
beforeAll(async () => { p = await prepare(path.join(__dirname, "entry-outputs.tsx")); }, 120_000);
afterAll(async () => { await p?.close(); });
const SKIP = (ctx: { skip: () => void }) => p.skipReason && ctx.skip();
async function open(cfg: Record<string, unknown>, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await p.browser!.newPage({ viewport: size });
  await page.goto(`file://${path.join(p.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const hits = (page: Page) => page.evaluate("window.__hits.map(h => h.url)") as Promise<string[]>;

describe("Batch 4 outputs, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (p?.skipReason) console.warn(`[batch-4 outputs mounted tests SKIPPED] ${p.skipReason}`);
    expect(true).toBe(true);
  });

  it("EXPORT shows what will leave before anything is downloaded: plan label, time zone, columns with private ones marked, and no download until the preview is ready", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "export" });
    const dlg = page.getByRole("dialog", { name: "Export" });
    await expect(dlg.locator("[data-plan-label]")).toHaveText("DRAFT (not issued)");
    await expect(dlg).toContainText("Draft or unknown");
    await expect(dlg).toContainText("Asia/Kolkata");
    await expect(dlg.locator("[data-export-columns]")).toContainText("Presenter contact (private)");
    await expect(dlg.locator("[data-private-included]")).toContainText("private information");
    await expect(dlg.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", /\/api\/cue-sheet\/export\?.*format=xlsx/);
    await shot(page, "b4-export-preview");
    // the preview was requested with preview=1 and nothing was downloaded
    expect((await hits(page)).filter((u) => u.startsWith("/api/cue-sheet/export")).every((u) => u.includes("preview=1"))).toBe(true);
    await page.close();
  }, 40_000);

  it("EXPORT from an issued version labels it Issued, lists the versions, and keeps contacts honest", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "export" });
    const dlg = page.getByRole("dialog", { name: "Export" });
    await dlg.getByLabel("Format").selectOption("json");
    await expect(dlg.getByLabel("Made from").locator("option")).toHaveCount(3);
    await dlg.getByLabel("Made from").selectOption({ label: "Issued version 2: After rehearsal" });
    await expect(dlg.locator("[data-plan-label]")).toHaveText("Issued version 2");
    await expect(dlg).toContainText("Issued");
    await expect(dlg).toContainText("not the issued version");
    await expect(dlg.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", /issue=i2/);
    await page.close();
  }, 40_000);

  it("EXPORT as a viewer: private fields are held back and said so, none are marked included", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "export", viewer: true });
    const dlg = page.getByRole("dialog", { name: "Export" });
    await expect(dlg.locator("[data-export-omitted]")).toContainText("Presenter contact (viewers do not receive contact details)");
    await expect(dlg.locator("[data-private-included]")).toHaveCount(0);
    await expect(dlg.locator("[data-export-columns]")).not.toContainText("Presenter contact");
    await page.close();
  }, 40_000);

  it("EXPORT with the server unreachable: says so, and offers no download", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "export", fail: true });
    const dlg = page.getByRole("dialog", { name: "Export" });
    await expect(dlg.getByRole("alert")).toContainText("Couldn't reach the server");
    await expect(dlg.getByRole("button", { name: "Download" })).toBeDisabled();
    await page.close();
  }, 40_000);

  it("EXPORT is keyboard operable: focus moves in on open, stays in while tabbing, and returns to the opener on Escape", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "export" });
    await page.getByRole("dialog", { name: "Export" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.locator("#opener").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Export" }).waitFor();
    await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'), undefined, { timeout: 3000 });
    // and Tab keeps focus in the dialog
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(`!!document.activeElement?.closest('[role="dialog"]')`)).toBe(true);
    }
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    // focus is returned to the control that opened it
    expect(await page.evaluate(`document.activeElement?.id`)).toBe("opener");
    await page.close();
  }, 40_000);

  it("SHARE PREVIEW (normal link): no phone numbers on any screen, operator-private fields listed as never sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "share" });
    const dlg = page.getByRole("dialog", { name: /What “Green room iPad” shows/ });
    await expect(dlg).toContainText("This is a normal link: no phone numbers on any screen.");
    await expect(dlg.locator('[data-screen="green-room"]')).toContainText("no phone numbers");
    await expect(dlg.locator('[data-screen="general"]')).toContainText("Receives: title, scheduledStart");
    await shot(page, "b4-share-preview");
    await page.close();
  }, 40_000);

  it("SHARE PREVIEW (backstage link): phone numbers only on the Green Room screen", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ which: "share", audience: "backstage" });
    const dlg = page.getByRole("dialog");
    await expect(dlg.locator('[data-screen="green-room"]')).toContainText("includes phone numbers");
    await expect(dlg.locator('[data-screen="general"]')).toContainText("no phone numbers");
    await page.close();
  }, 40_000);

  it("both dialogs pass axe (WCAG 2.2 AA) at phone width", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const which of ["export", "share"]) {
      const page = await open({ which }, { width: 375, height: 667 });
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(500);
      await page.addScriptTag({ path: AXE });
      const v = (await page.evaluate(`axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, rules: { "document-title": { enabled: false }, "html-has-lang": { enabled: false } } }).then(r => r.violations.map(x => x.id + ": " + x.nodes.map(n => n.target.join(" ")).slice(0, 3).join(" | ")))`)) as string[];
      expect(v, which).toEqual([]);
      const sw = (await page.evaluate("[document.documentElement.scrollWidth, document.documentElement.clientWidth]")) as number[];
      expect(sw[0], `${which} horizontal scroll`).toBeLessThanOrEqual(sw[1]);
      await page.close();
    }
  }, 90_000);
});
