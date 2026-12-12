// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, expect as V } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// Settings UI consistency, slice 1 (foundation and Event Details): the behaviour behind the visual change, on the REAL Settings
// page and shared primitives. Scripted outside world; touch targets are measured in a coarse-pointer context.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null; let dir = "";
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "details-fixture.ts")); ({ browser, skipReason, dir } = prepared); }, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, touch = false): Promise<Page> {
  const context = await browser!.newContext({ viewport: size, hasTouch: touch });
  const page = await context.newPage();
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await expect(page.locator("[data-event-details]")).toHaveAttribute("data-load", "ready");
  return page;
}
const described = (page: Page, label: string) => page.getByLabel(label, { exact: true }).evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" | "));

describe("Settings foundation and Event Details", () => {
  it("each field's persistent help is announced with it, and an error joins it without replacing it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    V(await described(p, "Event name")).toContain("Required. Up to");
    V(await described(p, "Start date (optional)")).toContain("first day");
    V(await described(p, "Venue (optional)")).toContain("Leave empty");
    V(await p.getByRole("button", { name: /^Timezone:/ }).evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" "))).toMatch(/Set for this event|Not set/);
    await p.getByLabel("Event name", { exact: true }).fill("");
    const both = await described(p, "Event name");
    V(both).toContain("Required. Up to"); V(both).toContain("name");
    await expect(p.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await p.context().close();
  });
  it("the time format control's accessible name starts with its visible label", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.getByRole("button", { name: /^Times shown as:/ })).toBeVisible();
    await p.context().close();
  });
  it("exactly one section is current in the list and in the phone menu; the others are not", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    const list = p.getByRole("navigation", { name: "Settings sections" });
    await expect(list.locator("[aria-current]")).toHaveText("Event Details");
    await list.getByRole("button", { name: "Auditoriums", exact: true }).click();
    await expect(list.locator("[aria-current]")).toHaveCount(1);
    await expect(list.locator("[aria-current]")).toHaveText("Auditoriums");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.getByRole("button", { name: /Settings section — currently Auditoriums/ }).click();
    const menu = p.getByRole("group", { name: "Settings sections" });
    await expect(menu.locator("[aria-current]")).toHaveText("Auditoriums");
    await p.context().close();
  });
  it("with a coarse pointer, section rows, the phone trigger and the disclosures are at least 44px tall", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 1024, height: 768 }, true);
    const short = (sel: string) => p.locator(sel).evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > 0).map((e) => [e.textContent?.trim().slice(0, 30), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => (h as number) < 44));
    V(await short("nav[aria-label='Settings sections'] button")).toEqual([]);
    V(await short("main summary")).toEqual([]);
    await p.setViewportSize({ width: 390, height: 844 });
    V(await short("button[aria-label^='Settings section — currently']")).toEqual([]);
    await p.getByRole("button", { name: /Settings section — currently/ }).click();
    V(await short("[role=group][aria-label='Settings sections'] button")).toEqual([]);
    await p.context().close();
  });
  it("on a phone at 200% text, every row of the section menu can be reached: the menu is not hidden under the app header", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 390, height: 844 }, true);
    await p.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await p.getByRole("button", { name: /Settings section — currently/ }).click();
    const rows = p.getByRole("group", { name: "Settings sections" }).getByRole("button");
    await expect(rows.first()).toBeVisible();
    const hidden = await rows.evaluateAll((els) => els.filter((e) => { e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !(hit === e || e.contains(hit)); }).map((e) => e.textContent));
    V(hidden).toEqual([]);
    await p.context().close();
  });
  it("on a phone at 200% text, Tab walks the whole section menu and each focused row is on screen and on top; the menu keeps its scroll position", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 390, height: 844 }, true);
    await p.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    const trigger = p.getByRole("button", { name: /Settings section — currently/ });
    await trigger.focus(); await p.keyboard.press("Enter");
    const group = p.getByRole("group", { name: "Settings sections" });
    await expect(group).toBeVisible();
    const total = await group.getByRole("button").count();
    const bad: string[] = [];
    for (let i = 0; i < total; i++) {
      await p.keyboard.press("Tab"); await p.waitForTimeout(80); // let the placement hook run after the focus scroll
      const r = await p.locator(":focus").evaluate((e) => { const b = e.getBoundingClientRect(); const h = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { name: e.textContent ?? "", ok: !!h && (h === e || e.contains(h)) && b.top >= 0 && b.bottom <= window.innerHeight + 1 }; });
      if (!r.ok) bad.push(r.name);
    }
    V(bad).toEqual([]);
    await p.context().close();
  });
});
