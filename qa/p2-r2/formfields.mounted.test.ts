// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// Remaining-local R1 F4: the real form-fields editor against a model of the route's compare-and-set contract. A stale save changes nothing and keeps the draft; newer typing survives an older save.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-formfields.tsx"), path.join(__dirname, "formfields-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const open = async (cfg: Record<string, unknown> = {}): Promise<Page> => { const page = await browser!.newPage({ viewport: { width: 900, height: 900 } }); await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`); await page.locator("[data-form-fields]").waitFor(); return page; };
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const label = (p: Page, key: string) => p.locator(`[data-field="${key}"]`).getByLabel("Label");
// Using the standard fields now asks first (a concise impact summary); this presses the button and then confirms in the dialog.
const resetNow = async (p: Page) => { await p.getByRole("button", { name: "Use the standard fields" }).first().click(); await p.getByRole("alertdialog").getByRole("button", { name: "Use the standard fields" }).click(); };
const save = (p: Page) => p.getByRole("button", { name: "Save fields" });
type Stored = { fields: { key: string; label: string }[]; definitionVersion: number } | null;
const storedLabel = async (p: Page, key: string) => ((await h<Stored>(p, "stored()"))?.fields.find((f) => f.key === key))?.label;

describe("R1 F4: form fields save and reset are compare-and-set", () => {
  it("a stale tab's save is refused: nothing is overwritten, the draft stays, Save is held until the person chooses; 'keep my draft' then saves on top deliberately", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await label(page, "name").fill("Mine");
    await h(page, "external('Theirs')");
    await save(page).click();
    await expect(page.locator("[data-form-conflict]")).toContainText("Your edits are kept below and nothing was overwritten");
    await expect(page.getByText("Nothing was saved and your draft is still here.")).toBeVisible();
    await expect(label(page, "name")).toHaveValue("Mine");
    expect(await storedLabel(page, "name")).toBe("Theirs");
    expect((await h<{ status: number }[]>(page, "log()")).map((c) => c.status)).toEqual([409]);
    await expect(save(page)).toBeDisabled();
    await expect(page.locator("#why-ff-save")).toContainText("until you choose");
    await page.getByRole("button", { name: "Review the current fields" }).click();
    await expect(page.locator("[data-form-conflict]")).toContainText("Compared with your draft");
    await page.getByRole("button", { name: "Keep my edits on top of the current fields" }).click();
    await expect(page.locator("[data-form-conflict]")).toHaveCount(0);
    await expect(label(page, "name")).toHaveValue("Mine");
    await save(page).click();
    await expect(page.getByText(/Saved as version 3/)).toBeVisible();
    expect(await storedLabel(page, "name")).toBe("Mine");
  });
  it("'use the current fields' discards the draft only when asked", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await label(page, "name").fill("Mine");
    await h(page, "external('Theirs')");
    await save(page).click();
    await page.getByRole("button", { name: "Review the current fields" }).click();
    await page.getByRole("button", { name: "Use the current fields (discard my edits)" }).click();
    await expect(label(page, "name")).toHaveValue("Theirs");
    await expect(page.locator("[data-form-conflict]")).toHaveCount(0);
  });
  it("RESET is conditional too: a stale reset is refused and the definition stays", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await h(page, "external('Theirs')");
    await resetNow(page);
    await expect(page.locator("[data-form-conflict]")).toBeVisible();
    expect(await h(page, "stored()")).not.toBeNull();
    expect(await storedLabel(page, "name")).toBe("Theirs");
  });
  it("a tab that opened on the STANDARD fields cannot overwrite a definition someone saved since", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({});
    await label(page, "name").fill("Mine");
    await h(page, "external('Theirs')");
    await save(page).click();
    await expect(page.locator("[data-form-conflict]")).toBeVisible();
    expect(await storedLabel(page, "name")).toBe("Theirs");
    expect((await h<{ status: number }[]>(page, "log()")).map((c) => c.status)).toEqual([409]);
  });
  it("newer typing made while an older save is in flight is kept; the baseline becomes what the server confirmed", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await h(page, "mode.hold = 1");
    await label(page, "name").fill("First");
    await save(page).click();
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await page.locator('[data-field="remarks"]').getByLabel("Label").fill("Typed while saving");
    await h(page, "release()");
    await expect(page.getByText(/Saved as version 2/)).toBeVisible();
    await expect(page.locator('[data-field="remarks"]').getByLabel("Label")).toHaveValue("Typed while saving");
    await expect(save(page)).toBeEnabled(); // the newer edit is still a pending change against the confirmed baseline
    await save(page).click();
    await expect(page.getByText(/Saved as version 3/)).toBeVisible();
  });
  it("a RESET in flight does not replace newer typing with the standard fields", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await h(page, "mode.hold = 1");
    await resetNow(page);
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await label(page, "name").fill("Typed during reset");
    await h(page, "release()");
    await expect(page.getByText("Back to the standard fields.")).toBeVisible();
    await expect(label(page, "name")).toHaveValue("Typed during reset");
    expect(await h(page, "stored()")).toBeNull();
  });
  it("a failed read after a save does not turn the baseline into the default fields: the next save is accepted, nothing says 'standard fields'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await label(page, "name").fill("One");
    await save(page).click();
    await expect(page.getByText(/Saved as version 2/)).toBeVisible();
    await h(page, "mode.failGet = true");
    await label(page, "name").fill("Two");
    await save(page).click();
    await expect(page.getByText(/Saved as version 3/)).toBeVisible();
    await expect(page.getByText("Using the standard fields.")).toHaveCount(0);
    expect((await h<{ status: number }[]>(page, "log()")).map((c) => c.status)).toEqual([200, 200]);
  });
  it("a lost reply is unknown, the draft stays, and the check reads what the server holds", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ seeded: true });
    await h(page, "mode.lose = 1");
    await label(page, "name").fill("Maybe saved");
    await save(page).click();
    await expect(page.getByText(/may or may not have been applied/).first()).toBeVisible();
    await expect(label(page, "name")).toHaveValue("Maybe saved");
    await page.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(page.getByText(/The server shows custom fields, version 2/)).toBeVisible();
  });
});
