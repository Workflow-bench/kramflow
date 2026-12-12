// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// The documented "commit-to-effect" gap (settings-navigation R3, open since): a dialog opened by a non-discrete update (a timer or
// a resolved fetch) was visible before its passive effects ran, so for that window focus stayed on the control behind it, the page
// behind was not inert and Escape had no listener. A key pressed then acted on the page behind the dialog (for example Enter on the
// "send" button that is still focused). The probe runs in a MutationObserver callback the moment the dialog appears in the DOM — a
// microtask, so it runs before passive effects but after layout effects — and records what a key would reach at that instant.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "dialog-async-open-entry.tsx")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function page(): Promise<Page> {
  const c = await browser!.newContext({ viewport: { width: 1024, height: 700 } });
  const p = await c.newPage(); await p.goto(`file://${prepared.dir}/index.html#%7B%7D`); await p.waitForFunction(() => (window as any).__ready === true);
  return p;
}

for (const [kind, role] of [["confirm", "alertdialog"], ["modal", "dialog"], ["sheet", "dialog"]] as const) {
  describe(`${kind} opened by a timer`, () => {
    it("the instant it appears, focus is inside it, the page behind is inert, and Escape closes it", async (ctx) => {
      if (SKIP(ctx)) return; const p = await page();
      await p.locator("#opener").focus();
      await p.evaluate(({ kind, role }) => {
        const w = window as any; w.__probe = null;
        const mo = new MutationObserver(() => {
          const d = document.querySelector(`[role=${role}]`); if (!d || w.__probe) return;
          mo.disconnect();
          const a = document.activeElement as HTMLElement | null;
          const opener = document.getElementById("opener")!;
          w.__probe = { focusInside: !!a && d.contains(a), openerInert: !!opener.closest("[inert]") };
          (a ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          w.__probe.closedAfterEscape = w.__closed.includes(kind);
        });
        mo.observe(document.body, { childList: true, subtree: true });
        w.__openLater(kind);
      }, { kind, role });
      await expect.poll(() => p.evaluate(() => (window as any).__probe)).not.toBeNull();
      const probe = await p.evaluate(() => (window as any).__probe);
      expect(probe).toEqual({ focusInside: true, openerInert: true, closedAfterEscape: true });
      await expect(p.getByRole(role)).toHaveCount(0);
      expect(await p.evaluate(() => (window as any).__sends)).toBe(0);
      await p.context().close();
    });
  });
}
