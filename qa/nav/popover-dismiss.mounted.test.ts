// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Whole-app audit F04/F05, in real Chrome with the app CSS and real keyboard input:
// F04 — keyboard focus leaving a popup dismisses it (without stealing the new focus); Escape inside returns focus to the trigger;
//       a dialog opened FROM the popup (outside its DOM subtree) is a layer above and does not dismiss it; a Select inside a
//       Modal closes on Escape/Tab without closing the Modal.
// F05 — an OverflowMenu taller than the window is capped and scrolls internally; Home/End focus visible items; each item's
//       callback runs at most once.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "popover-dismiss-entry.tsx")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function page(size = { width: 1024, height: 600 }): Promise<Page> {
  const c = await browser!.newContext({ viewport: size });
  const p = await c.newPage(); await p.goto(`file://${prepared.dir}/index.html#%7B%7D`); await p.waitForFunction(() => (window as any).__ready === true);
  return p;
}
const active = (p: Page) => p.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || "");
const popoverOpen = (p: Page) => p.locator('[role=dialog][aria-label="Probe popover"]').count();

describe("Popover dismissal (F04)", () => {
  it("Tab past the last control closes the popover and leaves focus where the user moved it", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    await p.locator("#pop-trigger").focus(); await p.keyboard.press("Enter");
    await expect.poll(() => active(p)).toBe("pop-first");
    await p.keyboard.press("Tab"); expect(await active(p)).toBe("pop-confirm"); expect(await popoverOpen(p)).toBe(1);
    await p.keyboard.press("Tab");
    expect(await active(p)).toBe("after-popover");
    expect(await popoverOpen(p)).toBe(0);
    await p.context().close();
  });
  it("Escape inside closes it and returns focus to the trigger", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    await p.locator("#pop-trigger").focus(); await p.keyboard.press("Enter");
    await expect.poll(() => active(p)).toBe("pop-first");
    await p.keyboard.press("Escape");
    expect(await popoverOpen(p)).toBe(0); expect(await active(p)).toBe("pop-trigger");
    await p.context().close();
  });
  it("a mouse press outside closes it without moving focus to the trigger", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    await p.locator("#pop-trigger").click(); await expect.poll(() => popoverOpen(p)).toBe(1);
    await p.locator("#after-popover").click();
    expect(await popoverOpen(p)).toBe(0); expect(await active(p)).toBe("after-popover");
    await p.context().close();
  });
  it("a confirmation opened from inside the popover is a layer above: the popover stays open under it, and Escape closes only the confirmation", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    await p.locator("#pop-trigger").focus(); await p.keyboard.press("Enter");
    await expect.poll(() => active(p)).toBe("pop-first");
    await p.keyboard.press("Tab"); await p.keyboard.press("Enter");
    await expect(p.getByRole("alertdialog")).toBeVisible();
    await expect.poll(() => p.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]"))).toBe(true);
    expect(await popoverOpen(p)).toBe(1);
    await p.keyboard.press("Escape");
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    expect(await popoverOpen(p)).toBe(1);
    expect(await p.evaluate(() => (window as any).__confirms)).toBe(0);
    await p.context().close();
  });
  it("a Select inside a Modal: Escape closes the list but not the Modal; Tab out of the open list closes it and stays in the Modal", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    await p.locator("#open-modal").click(); await expect(p.getByRole("dialog", { name: "Probe modal" })).toBeVisible();
    // The Modal places its own initial focus a moment after opening; wait for that before moving focus to the trigger.
    await expect.poll(() => p.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))).toBe(true);
    const trig = p.getByRole("button", { name: /Probe select/ }); await trig.focus();
    await expect.poll(() => active(p)).toMatch(/Probe select/);
    await p.keyboard.press("Enter");
    await expect(p.getByRole("listbox")).toBeVisible();
    const inList = () => p.evaluate(() => document.activeElement?.tagName === "INPUT" && !!document.activeElement.closest(".relative")?.querySelector("[role=listbox]"));
    await expect.poll(inList).toBe(true); // the list has opened and moved focus into its filter field
    await p.keyboard.press("Escape");
    await expect(p.getByRole("listbox")).toHaveCount(0); await expect(p.getByRole("dialog", { name: "Probe modal" })).toBeVisible();
    await expect.poll(() => active(p)).toMatch(/Probe select/); // Escape returned focus to the trigger
    await trig.focus(); await p.keyboard.press("Enter"); await expect(p.getByRole("listbox")).toBeVisible();
    await expect.poll(inList).toBe(true);
    await p.keyboard.press("Tab");
    await expect(p.getByRole("listbox")).toHaveCount(0); await expect(p.getByRole("dialog", { name: "Probe modal" })).toBeVisible();
    expect(await p.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))).toBe(true);
    await p.context().close();
  });
});

describe("OverflowMenu in a short window (F05)", () => {
  it("is capped inside the window, scrolls internally, Home/End focus visible items, Escape returns to the trigger", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 1024, height: 420 });
    const t = p.getByRole("button", { name: "Probe menu" }); await t.focus(); await p.keyboard.press("Enter");
    const menu = p.getByRole("menu", { name: "Probe menu" }); await expect(menu).toBeVisible();
    await expect.poll(() => active(p)).toBe("Menu item 1");
    const box = await menu.boundingBox(); expect(box!.y).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height).toBeLessThanOrEqual(420.5);
    expect(await menu.evaluate((m) => m.scrollHeight > m.clientHeight && getComputedStyle(m).overflowY === "auto")).toBe(true);
    const visible = () => p.evaluate(() => { const e = document.activeElement!; const r = e.getBoundingClientRect(); const m = e.closest("[role=menu]")!.getBoundingClientRect(); return { text: e.textContent?.trim(), inside: r.top >= m.top - 0.5 && r.bottom <= m.bottom + 0.5 && r.bottom <= innerHeight + 0.5 }; });
    await p.keyboard.press("End"); expect(await visible()).toEqual({ text: "Menu item 14", inside: true });
    await p.keyboard.press("Home"); expect(await visible()).toEqual({ text: "Menu item 1", inside: true });
    await p.keyboard.press("ArrowUp"); expect(await visible()).toEqual({ text: "Menu item 14", inside: true });
    await p.keyboard.press("Escape"); await expect(menu).toHaveCount(0); expect(await active(p)).toBe("Probe menu");
    await p.context().close();
  });
  it("activating an item runs its callback exactly once and closes the menu", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 1024, height: 420 });
    const t = p.getByRole("button", { name: "Probe menu" }); await t.focus(); await p.keyboard.press("Enter");
    await expect.poll(() => active(p)).toBe("Menu item 1"); // the menu has opened and focused its first item
    await p.keyboard.press("End"); await p.keyboard.press("Enter");
    await expect(p.getByRole("menu")).toHaveCount(0);
    await p.waitForTimeout(150);
    expect(await p.evaluate(() => (window as any).__menuCalls)).toBe(1);
    await p.context().close();
  });
});
