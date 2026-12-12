// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, expect as V } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// The shared SectionNavigation component on its own: real component, app CSS, real Chrome. Settings-specific behaviour (drafts, guards,
// access) is covered by the Settings suites; this file covers the component contract itself.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null; let dir = "";
beforeAll(async () => { prepared = await prepare("../nav/section-navigation-entry.tsx"); ({ browser, skipReason, dir } = prepared); }, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, touch = false, text200 = false): Promise<Page> {
  const context = await browser!.newContext({ viewport: size, hasTouch: touch });
  const page = await context.newPage();
  if (text200) await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; }));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await expect(page.locator("[data-pane]")).toBeVisible();
  return page;
}
const list = (p: Page) => p.getByRole("navigation", { name: "Settings sections" });
const trigger = (p: Page) => p.getByRole("button", { name: /Settings section — currently/ });
const menu = (p: Page) => p.getByRole("group", { name: "Settings sections" });
const picked = (p: Page) => p.evaluate(() => (window as unknown as { __picked: string[] }).__picked);

describe("SectionNavigation", () => {
  it("renders one plain list in the given order: no headings, rules, icons or markers; button names are exactly the labels", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    V(await list(p).getByRole("button").evaluateAll((els) => els.map((e) => e.textContent?.trim()))).toEqual(["Event Details", "Defaults and ownership", "Auditoriums", "Collaborators", "Form fields", "Connections", "External API", "Device control", "Chat updates", "Signed-in devices", "Navigation", "Danger Zone"]);
    V(await list(p).locator("p, h1, h2, h3, svg, img, hr").count()).toBe(0);
    V(await list(p).evaluate((n) => [...n.querySelectorAll("*")].filter((e) => parseFloat(getComputedStyle(e).borderTopWidth) > 0 || parseFloat(getComputedStyle(e).borderLeftWidth) > 0).length)).toBe(0);
    // No selection ornament on any row, current or not: no pseudo-element content, no inset shadow, no left border.
    V(await list(p).getByRole("button").evaluateAll((els) => els.map((e) => { const b = getComputedStyle(e, "::before"), a = getComputedStyle(e, "::after"), s = getComputedStyle(e); return b.content === "none" && a.content === "none" && !/inset/.test(s.boxShadow) && s.borderLeftWidth === "0px"; }).every(Boolean))).toBe(true);
    await p.context().close();
  });
  it("a caller's smaller list is shown as given (no empty or leftover entries)", async (ctx) => {
    if (SKIP(ctx)) return;
    const a = await open({ variant: "restricted" });
    V(await list(a).getByRole("button").count()).toBe(9);
    V(await list(a).getByRole("button", { name: "Danger Zone" }).count()).toBe(0);
    await a.context().close();
  });
  it("exactly one item is current (aria-current=true); hover is lighter than current and never changes it; keyboard focus is a different cue", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    const rows = list(p).getByRole("button");
    await expect(list(p).locator("[aria-current]")).toHaveCount(1);
    await expect(list(p).locator("[aria-current]")).toHaveAttribute("aria-current", "true");
    const paint = (name: string) => rows.filter({ hasText: name }).first().evaluate((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, ring: s.boxShadow, weight: s.fontWeight, color: s.color }; });
    const current = await paint("Event Details");
    const idle = await paint("Collaborators");
    await rows.filter({ hasText: "Collaborators" }).hover(); await p.waitForTimeout(250);
    const hover = await paint("Collaborators");
    V(hover.bg).not.toBe(current.bg);        // a hovered row is not the current fill
    V(hover.bg).not.toBe(idle.bg);           // but hover is visible
    V(current.weight).toBe("500"); V(hover.weight).toBe("400"); // current is the only medium-weight row
    V(hover.color).not.toBe(idle.color);     // hover brightens the label
    await expect(list(p).locator("[aria-current]")).toHaveText("Event Details");
    await p.mouse.move(700, 400);
    await p.keyboard.press("Tab");
    for (let i = 0; i < 30; i++) { const hit = await p.evaluate(() => document.activeElement?.closest("nav[aria-label='Settings sections']") ? document.activeElement.textContent : null); if (hit === "Defaults and ownership") break; await p.keyboard.press("Tab"); }
    const focus = await paint("Defaults and ownership");
    V(focus.ring).not.toBe("none");          // the 2px focus ring
    V(current.ring).toBe("none");            // current alone has no ring
    V(focus.weight).toBe("400");
    await p.context().close();
  });
  it("a click selects once and calls the callback once; the current item follows", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await list(p).getByRole("button", { name: "Auditoriums", exact: true }).click();
    V(await picked(p)).toEqual(["auditoriums"]);
    await expect(list(p).locator("[aria-current]")).toHaveText("Auditoriums");
    await expect(p.locator("[data-pane]")).toHaveText("auditoriums");
    await p.context().close();
  });
  it("long labels wrap inside their row: nothing is clipped, no horizontal overflow, the row grows", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ variant: "long" }, { width: 768, height: 900 });
    const r = await list(p).getByRole("button").first().evaluate((e) => ({ clipped: e.scrollWidth > e.clientWidth + 1, h: e.getBoundingClientRect().height, line: parseFloat(getComputedStyle(e).lineHeight) }));
    V(r.clipped).toBe(false); V(r.h).toBeGreaterThan(r.line * 2);
    V(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await p.context().close();
  });
  it("only one rendering is in the accessibility tree and tab order: the list on a desktop, the trigger on a phone", async (ctx) => {
    if (SKIP(ctx)) return;
    const d = await open();
    await expect(trigger(d)).toBeHidden(); await expect(list(d)).toBeVisible();
    V(await d.locator("nav button:visible").count()).toBe(12);
    await d.setViewportSize({ width: 390, height: 844 });
    await expect(list(d)).toBeHidden(); await expect(trigger(d)).toBeVisible();
    V(await d.locator("nav button:visible").count()).toBe(1);
    V(await d.evaluate(() => { const ids = [...document.querySelectorAll("[id]")].map((e) => e.id); return ids.length - new Set(ids).size; })).toBe(0);
    await d.context().close();
  });
  it("compact: trigger names the screen and the current section; choosing closes the menu once, updates the label and puts focus on the trigger", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 390, height: 844 }, true);
    await expect(trigger(p)).toHaveAttribute("aria-label", "Settings section — currently Event Details");
    V((await trigger(p).innerText()).trim()).toBe("Event Details"); // one line: the full current section, no kicker
    await trigger(p).click(); await expect(menu(p)).toBeVisible();
    await expect(trigger(p)).toHaveAttribute("aria-expanded", "true");
    await menu(p).getByRole("button", { name: "Form fields", exact: true }).click();
    await expect(menu(p)).toHaveCount(0);
    await expect(trigger(p)).toHaveAttribute("aria-label", "Settings section — currently Form fields");
    await expect.poll(() => trigger(p).evaluate((e) => e === document.activeElement)).toBe(true);
    V(await picked(p)).toEqual(["fields"]);
    await p.context().close();
  });
  it("compact: Escape closes without changing the selection and returns focus to the trigger; an outside click closes without taking focus", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 390, height: 844 }, true);
    await trigger(p).focus(); await p.keyboard.press("Enter"); await expect(menu(p)).toBeVisible();
    await p.keyboard.press("Tab"); await p.keyboard.press("Tab");
    await p.keyboard.press("Escape"); await expect(menu(p)).toHaveCount(0);
    V(await trigger(p).evaluate((e) => e === document.activeElement)).toBe(true);
    await expect(trigger(p)).toHaveAttribute("aria-label", "Settings section — currently Event Details");
    V(await picked(p)).toEqual([]);
    await trigger(p).click(); await expect(menu(p)).toBeVisible();
    await p.mouse.click(378, 28); // the header stand-in, beside the menu: not focusable
    await expect(menu(p)).toHaveCount(0);
    V(await p.evaluate(() => document.activeElement === document.body)).toBe(true); // focus was not moved to the trigger or anywhere else
    V(await picked(p)).toEqual([]);
    await p.context().close();
  });
  it("compact menu: every row can be reached and tapped after placement, including the last, at 320 and 390 with 200% text; the menu sits under dialogs and over the header", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, h] of [[320, 700], [390, 844]] as const) {
      const p = await open({}, { width: w, height: h }, true, true);
      const names = ["Event Details", "Defaults and ownership", "Auditoriums", "Collaborators", "Form fields", "Connections", "External API", "Device control", "Chat updates", "Signed-in devices", "Navigation", "Danger Zone"];
      for (const name of names) {
        if (!(await menu(p).count())) { await trigger(p).scrollIntoViewIfNeeded(); await trigger(p).tap(); await menu(p).waitFor(); }
        const row = menu(p).getByRole("button", { name, exact: true });
        await row.evaluate((e) => e.scrollIntoView({ block: "nearest" })); await p.waitForTimeout(150); // after the placement frame, not the same tick
        const hit = await row.evaluate((e) => { const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const t = document.elementFromPoint(x, y); return { ok: !!t && (t === e || e.contains(t)), x, y, h: r.height }; });
        V(hit.ok, `${w}: ${name} is under another element`).toBe(true);
        V(hit.h).toBeGreaterThanOrEqual(44);
        await p.touchscreen.tap(hit.x, hit.y); await p.waitForTimeout(120);
        await expect(trigger(p)).toHaveAttribute("aria-label", `Settings section — currently ${name}`);
      }
      V((await picked(p)).length).toBe(names.length);
      const z = await (async () => { await trigger(p).tap(); await menu(p).waitFor(); return p.evaluate(() => { const zi = (el: Element | null) => { for (let e = el; e; e = e.parentElement) { const v = getComputedStyle(e).zIndex; if (v !== "auto") return Number(v); } return 0; }; return { menu: zi(document.querySelector("[role=group][aria-label='Settings sections']")), header: zi(document.querySelector("[data-shell-header]")) }; }); })();
      V(z.menu).toBeGreaterThan(z.header); V(z.menu).toBeLessThan(50);
      await p.context().close();
    }
  });
  it("with a coarse pointer every row and the trigger is at least 44px tall in real layout", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, { width: 1024, height: 768 }, true);
    V(await list(p).getByRole("button").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length)).toBe(0);
    await p.setViewportSize({ width: 390, height: 844 });
    V((await trigger(p).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await p.context().close();
  });
  it("items with an href render as links with aria-current=page; items without render as buttons", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ variant: "links" });
    const a = list(p).getByRole("link", { name: "Overview" });
    await expect(a).toHaveAttribute("href", "#/overview");
    await expect(a).toHaveAttribute("aria-current", "page");
    V(await list(p).getByRole("button").count()).toBe(0);
    V(await list(p).getByRole("link", { name: "Reports" }).getAttribute("aria-current")).toBeNull();
    await p.context().close();
  });
  it("forced layouts render only that form (list: no trigger; compact: no list)", async (ctx) => {
    if (SKIP(ctx)) return;
    const a = await open({ layout: "list" }, { width: 390, height: 844 });
    await expect(list(a)).toBeVisible(); V(await trigger(a).count()).toBe(0); await a.context().close();
    const b = await open({ layout: "compact" }, { width: 1280, height: 800 });
    await expect(trigger(b)).toBeVisible(); V(await list(b).count()).toBe(0); await b.context().close();
  });
});
