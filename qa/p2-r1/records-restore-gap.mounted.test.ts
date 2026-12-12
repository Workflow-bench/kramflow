// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// Diagnosis of the full-run "doubled text" failure in records-r2 (R2-F2, 'switching back and forth…'): the value read was
// "Task ATask A and newer words". Cause: when a kind's form became writable (its records read answered), the form was
// rendered enabled but EMPTY, and the saved draft was put back one passive effect later. Input arriving in that gap (a
// Playwright fill under load, or a quick person on a slow phone) was merged with, or replaced by, the restored draft.
// This test watches the exact moment the form becomes writable (a MutationObserver callback runs before React's passive
// effects) and records what the field shows then. Same real RecordsView, entry and fixture as records-r2. Not a database.
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function open(): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1100, height: 1000 } });
  await page.clock.install();
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({}))}`);
  await page.locator("[data-records]").waitFor();
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const task = (p: Page) => p.getByLabel("Task *");
const reason = (p: Page) => p.getByLabel("What happened *");
const goRun = async (p: Page) => { await p.getByRole("button", { name: "Run record" }).click(); await reason(p).waitFor(); };

describe("Records: a kind's saved draft is in place the moment its form becomes writable", () => {
  it("the Task field is never writable-and-empty before its draft is put back; text typed at that moment is kept on top of the draft", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.hold = 1");
    await task(page).fill("Task A draft");
    await expect.poll(async () => JSON.stringify(await h(page, "storage()"))).toContain("Task A draft"); // the draft is saved on this device
    await goRun(page);
    // Arm the probe: the first time the Task field exists and is enabled, record its value and append " X" the way a key
    // press would (native setter + input event), before any passive effect of that render can run.
    await page.evaluate(() => {
      const w = window as unknown as { __probe: { firstValue: string | null } };
      w.__probe = { firstValue: null };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const look = () => {
        const el = document.getElementById("f-title") as HTMLInputElement | null;
        if (!el || el.disabled || el.closest("fieldset")?.disabled || w.__probe.firstValue !== null) return;
        w.__probe.firstValue = el.value;
        setter.call(el, el.value + " X");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        mo.disconnect();
      };
      const mo = new MutationObserver(look);
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
    });
    await page.getByRole("button", { name: "Collaboration" }).click();
    await page.getByRole("button", { name: "Task", exact: true }).click();
    await task(page).waitFor();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __probe: { firstValue: string | null } }).__probe.firstValue)).not.toBeNull();
    expect(await page.evaluate(() => (window as unknown as { __probe: { firstValue: string } }).__probe.firstValue)).toBe("Task A draft");
    await page.clock.runFor(50);
    await expect(task(page)).toHaveValue("Task A draft X");
    await page.close();
  });
});
