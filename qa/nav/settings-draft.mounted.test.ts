// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// F2: the unsaved Settings → Navigation draft, through the REAL Settings page and its real section switcher (which unmounts the
// Navigation panel when another section is chosen). Scripted outside world only; nothing is saved to any server or shared data.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "fixture.ts"));
  ({ browser, skipReason, dir } = prepared);
}, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[settings pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await page.locator("[data-shell-header]").waitFor();
  return page;
}
// The real switcher: the desktop list at md and up, the phone popover below it.
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape"); // the phone popover stays open after a choice; close it the way a person would
}
const readiness = (page: Page) => page.getByRole("checkbox", { name: /Readiness/ });
const saveBtn = (page: Page) => page.getByRole("button", { name: "Save navigation" });

describe("Settings → Navigation draft through the real section switcher", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[settings draft mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  for (const [name, size] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
    it(`${name}: an unsaved draft survives Navigation → another section → Navigation, still unsaved and still saveable`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({}, size);
      await goTo(page, "Navigation");
      await expect(readiness(page)).not.toBeChecked();
      await readiness(page).check();
      await expect(saveBtn(page)).toBeEnabled();
      await goTo(page, "Event Details");
      await expect(page.locator("[data-navigation-prefs]")).toHaveCount(0); // the panel really was unmounted
      await goTo(page, "Navigation");
      await expect(readiness(page)).toBeChecked();
      await expect(saveBtn(page)).toBeEnabled();
      await expect(page.locator("[data-nav-prefs-dirty]")).toBeVisible();
      expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kf.nav")))).toEqual([]); // nothing was written by browsing
      await saveBtn(page).click();
      expect(await page.evaluate(() => localStorage.getItem("kf.nav.v1.user-aaaa"))).toContain("readiness");
      await page.close();
    }, 60_000);
  }

  it("Reset to defaults and Save are the deliberate ways the draft changes: after Save the draft is gone, a reset replaces it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await goTo(page, "Navigation");
    await readiness(page).check();
    await page.getByRole("button", { name: "Reset selection to defaults" }).click();
    await expect(readiness(page)).not.toBeChecked();
    await readiness(page).check();
    await saveBtn(page).click();
    await goTo(page, "Event Details");
    await goTo(page, "Navigation");
    await expect(readiness(page)).toBeChecked(); // now the SAVED value, not a draft
    await expect(page.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    await expect(saveBtn(page)).toBeDisabled();
    await page.close();
  }, 60_000);

  it("a draft is never handed to another account: switching or losing the account drops it, and the first account does not get it back", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await goTo(page, "Navigation");
    await readiness(page).check();
    await goTo(page, "Event Details");
    await page.evaluate(() => (window as any).__setUser("user-bbbb")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await goTo(page, "Navigation");
    await expect(readiness(page)).not.toBeChecked(); // B sees B's saved value (the defaults), not A's draft
    await expect(saveBtn(page)).toBeDisabled();
    await page.evaluate(() => (window as any).__setUser("user-aaaa")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await expect(readiness(page)).not.toBeChecked(); // and A does not get the old draft back either
    await goTo(page, "Event Details");
    await page.evaluate(() => (window as any).__setUser(null)); // eslint-disable-line @typescript-eslint/no-explicit-any
    await goTo(page, "Navigation");
    await expect(readiness(page)).not.toBeChecked();
    await expect(saveBtn(page)).toBeDisabled(); // sign-in unknown: nothing can be saved
    await page.close();
  }, 60_000);

  it("storage failure keeps the draft, says so, and the draft still survives a section change", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ storage: "throw" });
    await page.addInitScript(() => {});
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); }; });
    await goTo(page, "Navigation");
    await readiness(page).check();
    await saveBtn(page).click();
    await expect(page.getByRole("alert")).toContainText(/Couldn't confirm this browser kept the change/);
    await goTo(page, "Event Details");
    await goTo(page, "Navigation");
    await expect(readiness(page)).toBeChecked();
    await expect(saveBtn(page)).toBeEnabled();
    await page.close();
  }, 60_000);
});
