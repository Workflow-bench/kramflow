// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Early-Tab regression for the shared dialog focus hook (R3 F1). R2 moved focus onto the dialog container in the same task the
// dialog becomes interactive; until the deferred first-control focus ran, a backward Tab from the container was not handled and left the dialog.
// ACTUAL browser key events (Playwright keyboard.press through the real browser input pipeline), real Modal / Sheet / ConfirmDialog and app CSS in installed Chrome.
// Frames are held by a bounded 1.5 s window (init script) so the "early" state is deterministic; the release is semantic: the test waits for the held frame to run, not for time.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "dialog-early-tab-entry.tsx")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const HOLD = () => { const raf = window.requestAnimationFrame.bind(window); (window as any).__frameHold = 0; (window as any).__frameRan = 0;
  window.requestAnimationFrame = (fn) => raf((ts) => { const wait = (window as any).__frameHold - performance.now(); if (wait > 0) setTimeout(() => { (window as any).__frameRan += 1; fn(performance.now()); }, wait); else { (window as any).__frameRan += 1; fn(ts); } }); };
async function page(): Promise<Page> {
  const c = await browser!.newContext({ viewport: { width: 1024, height: 768 } }); const p = await c.newPage(); p.setDefaultTimeout(15_000); await p.addInitScript(HOLD);
  await p.goto(`file://${prepared.dir}/index.html#%7B%7D`); await p.waitForFunction(() => typeof (window as any).__openKind === "function"); return p;
}
const ROLE = { modal: "dialog", sheet: "dialog", confirm: "alertdialog", stack: "alertdialog", empty: "dialog" } as const;
// Opens the way a person does: focus the launcher and press Enter (a real, discrete user event), with frames held for a bounded 1.5 s.
// (Opening through page.evaluate is a non-discrete React update whose passive effects run a few ms later; that is a different, harness-made gap.)
const holdOpen = async (p: Page, kind: string) => { await p.locator(`#open-${kind}`).focus(); await p.evaluate(() => { (window as any).__frameHold = performance.now() + 1500; }); await p.keyboard.press("Enter"); };
const openPlain = async (p: Page, kind: string) => { await p.locator(`#open-${kind}`).focus(); await p.keyboard.press("Enter"); };
// Position of the focused element among the dialog's focusable controls (-1 = not a control, -2 = outside the dialog).
const position = (p: Page, role: string) => p.getByRole(role as any).last().evaluate((el) => { const items = Array.from(el.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((x) => x.offsetParent !== null); const a = document.activeElement; return !el.contains(a) ? [-2, items.length] : [items.indexOf(a as HTMLElement), items.length]; });
const releaseFrames = (p: Page) => p.evaluate(() => { const w = window as any; const before = w.__frameRan; w.__frameHold = 0; return before; });
const active = (p: Page) => p.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.slice(0, 40) ?? "", role: document.activeElement?.getAttribute("role") }));
const inside = (p: Page, role: string) => p.getByRole(role as any).last().evaluate((el) => el.contains(document.activeElement));

describe("early Tab / Shift+Tab during the first-frame focus handoff (actual browser key events)", () => {
  for (const kind of ["modal", "sheet", "confirm"] as const) {
    it(`${kind}: early Shift+Tab lands on the last control inside the dialog, never on BODY`, async (ctx) => {
      SKIP(ctx); const p = await page(); await holdOpen(p, kind); await expect(p.getByRole(ROLE[kind])).toHaveCount(1);
      expect(await inside(p, ROLE[kind])).toBe(true);
      await p.keyboard.press("Shift+Tab");
      expect(await inside(p, ROLE[kind])).toBe(true);
      const [at, n] = await position(p, ROLE[kind]); expect(n).toBeGreaterThan(1); expect(at).toBe(n - 1); // the LAST control
      expect((await active(p)).tag).not.toBe("BODY");
      // The deferred first-control focus must not pull the person back after the key already placed focus.
      await p.waitForFunction(() => (window as any).__frameHold > 0 && performance.now() > (window as any).__frameHold + 50); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      expect(await position(p, ROLE[kind])).toEqual([n - 1, n]);
      await p.context().close();
    });
    it(`${kind}: early forward Tab lands on the first control inside the dialog`, async (ctx) => {
      SKIP(ctx); const p = await page(); await holdOpen(p, kind); await expect(p.getByRole(ROLE[kind])).toHaveCount(1);
      await p.keyboard.press("Tab");
      expect(await inside(p, ROLE[kind])).toBe(true);
      expect((await position(p, ROLE[kind]))[0]).toBe(0); // the FIRST control, not the container, not BODY
      expect((await active(p)).tag).not.toBe("BODY");
      await p.context().close();
    });
  }

  it("ordinary Tab / Shift+Tab after the frame ran still wrap at the first and last controls (modal)", async (ctx) => {
    SKIP(ctx); const p = await page(); await openPlain(p, "modal"); await expect(p.getByRole("dialog")).toHaveCount(1);
    await p.waitForFunction(() => document.activeElement?.tagName === "BUTTON" && !!document.activeElement.closest("[role=dialog]"));
    const first = await p.evaluate(() => document.activeElement!.textContent); // initial focus = first control
    await p.keyboard.press("Shift+Tab"); const wrapped = await p.evaluate(() => document.activeElement!.textContent);
    expect(wrapped).toContain("Modal last action"); expect(wrapped).not.toBe(first);
    await p.keyboard.press("Tab"); expect(await p.evaluate(() => document.activeElement!.textContent)).toBe(first);
    await p.context().close();
  });

  it("destructive confirm keeps the safe action as initial focus when no key was pressed early, and no key confirms", async (ctx) => {
    SKIP(ctx); const p = await page(); await holdOpen(p, "confirm"); await expect(p.getByRole("alertdialog")).toHaveCount(1);
    await releaseFrames(p); await p.waitForFunction(() => document.activeElement?.tagName === "BUTTON");
    expect((await active(p)).text).toContain("Keep it"); // data-initial-focus on the safe action
    await p.keyboard.press("Escape"); await expect(p.getByRole("alertdialog")).toHaveCount(0);
    expect(await p.evaluate(() => [(window as any).__confirmed, (window as any).__cancelled])).toEqual([0, 1]);
    await p.context().close();
  });

  it("an early Tab or Shift+Tab never confirms the destructive action, and Escape afterwards still cancels", async (ctx) => {
    SKIP(ctx); for (const key of ["Tab", "Shift+Tab"]) {
      const p = await page(); await holdOpen(p, "confirm"); await expect(p.getByRole("alertdialog")).toHaveCount(1);
      await p.keyboard.press(key); expect(await p.evaluate(() => (window as any).__confirmed)).toBe(0);
      await p.keyboard.press("Escape"); await expect(p.getByRole("alertdialog")).toHaveCount(0);
      expect(await p.evaluate(() => [(window as any).__confirmed, (window as any).__cancelled])).toEqual([0, 1]);
      await p.context().close();
    }
  });

  it("stacked dialogs: an early Shift+Tab and Tab stay in the TOP dialog; the lower dialog stays inert; closing returns to the lower dialog", async (ctx) => {
    SKIP(ctx); const p = await page(); await openPlain(p, "modal"); await expect(p.getByRole("dialog")).toHaveCount(1);
    await p.waitForFunction(() => !!document.activeElement?.closest("[role=dialog]") && document.activeElement !== document.querySelector("[role=dialog]")); // lower dialog fully settled
    await p.locator("#inner-confirm").focus(); await p.evaluate(() => { (window as any).__frameHold = performance.now() + 1500; }); await p.keyboard.press("Enter");
    await expect(p.getByRole("alertdialog")).toHaveCount(1);
    for (const key of ["Shift+Tab", "Tab", "Shift+Tab"]) {
      await p.keyboard.press(key);
      const [at, n] = await position(p, "alertdialog"); expect(at).toBeGreaterThanOrEqual(0); expect(n).toBe(2);
      expect(await p.evaluate(() => document.querySelector("[role=dialog]")!.closest("[inert]") !== null || document.querySelector("[role=dialog] [inert], [inert] [role=dialog]") !== null)).toBe(true);
    }
    await p.keyboard.press("Escape"); await expect(p.getByRole("alertdialog")).toHaveCount(0);
    expect(await p.evaluate(() => [(window as any).__confirmed, (window as any).__cancelled])).toEqual([0, 1]);
    await p.waitForFunction(() => !!document.activeElement?.closest("[role=dialog]")); // focus went back into the surviving lower dialog
    await p.context().close();
  });

  it("empty dialog (no controls): early and ordinary Tab / Shift+Tab stay contained, with no error", async (ctx) => {
    SKIP(ctx); const p = await page(); const errors: string[] = []; p.on("pageerror", (e) => errors.push(String(e)));
    await holdOpen(p, "empty"); await expect(p.getByRole("dialog")).toHaveCount(1);
    for (const key of ["Tab", "Shift+Tab"]) { await p.keyboard.press(key); expect(await inside(p, "dialog")).toBe(true); }
    await releaseFrames(p); await p.evaluate(() => new Promise((r) => setTimeout(r, 0))); // let the held frame fire (semantic: focus must be in the dialog either way)
    await p.waitForFunction(() => (window as any).__frameRan >= 1, null, { timeout: 5000 });
    for (const key of ["Tab", "Shift+Tab"]) { await p.keyboard.press(key); expect(await inside(p, "dialog")).toBe(true); }
    expect(errors).toEqual([]); await p.context().close();
  });

  it("closed before the deferred frame ran: no stale focus, the opener gets focus back, no leaked inert", async (ctx) => {
    SKIP(ctx); const p = await page(); const errors: string[] = []; p.on("pageerror", (e) => errors.push(String(e)));
    await holdOpen(p, "modal"); await expect(p.getByRole("dialog")).toHaveCount(1);
    await p.keyboard.press("Shift+Tab"); await p.keyboard.press("Escape"); await expect(p.getByRole("dialog")).toHaveCount(0);
    await p.waitForFunction(() => document.activeElement?.id === "open-modal");
    expect(await p.evaluate(() => document.querySelectorAll("[inert]").length)).toBe(0);
    await releaseFrames(p); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await p.evaluate(() => document.activeElement?.id)).toBe("open-modal"); expect(errors).toEqual([]);
    await p.context().close();
  });

  it("focus returns to the opener after a dialog that took an early Shift+Tab closes", async (ctx) => {
    SKIP(ctx); const p = await page(); await holdOpen(p, "sheet"); await expect(p.getByRole("dialog")).toHaveCount(1); await p.keyboard.press("Shift+Tab"); await p.keyboard.press("Escape");
    await expect(p.getByRole("dialog")).toHaveCount(0); await p.waitForFunction(() => document.activeElement?.id === "open-sheet");
    await p.context().close();
  });
});
