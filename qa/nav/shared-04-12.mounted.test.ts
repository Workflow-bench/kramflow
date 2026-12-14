// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 60_000 });
// Settings 04–12 shared changes, in real Chrome with app CSS: Checkbox (whole-label target, 44px on a coarse pointer, associated description, data hooks on the input),
// Disclosure (the accepted recipe: full-width summary, native Enter/Space, status visible while closed), ConfirmDialog phone padding (more room for the body at 320px with
// 200% text) and the compact section-menu trigger (a word is not broken when it fits). Actual browser input; text enlargement is html font-size 200% (emulation, not browser zoom).
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "shared-04-12-entry.tsx")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function page(size = { width: 1280, height: 800 }, opts: { touch?: boolean; zoom?: number } = {}): Promise<Page> {
  const c = await browser!.newContext({ viewport: size, hasTouch: !!opts.touch, isMobile: !!opts.touch });
  const p = await c.newPage(); await p.goto(`file://${prepared.dir}/index.html#%7B%7D`); await p.waitForFunction(() => typeof (window as any).__openDialog === "function");
  if (opts.zoom) await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, opts.zoom);
  return p;
}

describe("Checkbox", () => {
  it("the whole label toggles it, its description is announced with it, and data hooks reach the input", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    const box = p.getByRole("checkbox", { name: "I understand this signs out every device" });
    expect(await box.getAttribute("data-probe-ack")).toBe("");
    const desc = await box.evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" "));
    expect(desc).toContain("Closing first sends nothing.");
    await p.getByText("Closing first sends nothing.").click(); // a click on the description (part of the label) toggles it
    await expect(box).toBeChecked();
    await p.context().close();
  });
  it("on a coarse pointer the labelled checkbox is at least 44px tall; a hidden-label row checkbox is not padded", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 390, height: 844 }, { touch: true });
    const h = await p.evaluate(() => [...document.querySelectorAll("label")].map((l) => l.getBoundingClientRect().height));
    expect(await p.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    expect(h[0]).toBeGreaterThanOrEqual(43.5);
    expect(h[1]).toBeLessThan(43.5);
    await p.context().close();
  });
});

describe("Disclosure", () => {
  it("is a native disclosure: the full-width summary toggles, Enter and Space work, the status stays visible while closed, the title is a heading", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page();
    const d = p.locator("[data-probe-disclosure]"); const s = d.locator("summary");
    await expect(d.getByRole("heading", { level: 3, name: "Deleted auditoriums (2)" })).toHaveCount(1);
    await expect(p.locator("[data-probe-status]")).toBeVisible();
    const bs = await s.boundingBox(); const bd = await d.boundingBox();
    expect(Math.abs(bs!.width - bd!.width)).toBeLessThanOrEqual(3); // the target spans the whole row
    await p.mouse.click(bs!.x + bs!.width - 6, bs!.y + bs!.height / 2); expect(await d.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await s.focus(); await p.keyboard.press("Enter"); expect(await d.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    await p.keyboard.press("Space"); expect(await d.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await p.context().close();
  });
});

describe("ConfirmDialog at 320px with 200% text", () => {
  it("the body gets a usable scroll area and both buttons stay inside the window", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 320, height: 700 }, { touch: true, zoom: 200 });
    await p.evaluate(() => (window as any).__openDialog()); const dlg = p.getByRole("alertdialog"); await expect(dlg).toBeVisible(); await p.waitForTimeout(400);
    const m = await dlg.evaluate((el) => { const body = el.querySelector("[data-confirm-body]") as HTMLElement; const r = el.getBoundingClientRect(); const bs = [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect()); return { width: r.width, room: innerWidth - 2 * 0.75 * parseFloat(getComputedStyle(document.documentElement).fontSize), bodyH: body.getBoundingClientRect().height, scrolls: body.scrollHeight > body.clientHeight + 1, overflowY: getComputedStyle(body).overflowY, inside: bs.every((b) => b.top >= 0 && b.bottom <= innerHeight + 0.5 && b.left >= 0 && b.right <= innerWidth + 0.5) }; });
    if (!m.inside) console.warn("DIALOG-GEOMETRY", JSON.stringify(await dlg.evaluate((el) => ({ vh: innerHeight, vw: innerWidth, r: el.getBoundingClientRect(), btns: [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect()) }))));
    expect(m.inside, "both buttons inside the window").toBe(true);
    expect(m.width, "dialog uses the phone width (0.75rem side margins)").toBeGreaterThanOrEqual(m.room - 1);
    expect(m.bodyH, "body scroll area").toBeGreaterThanOrEqual(96);
    expect(await splitOf(p, ["Appreciation", "Gathering", "Leadership"]), "words kept whole").toEqual([]);
    if (m.scrolls) expect(["auto", "scroll"]).toContain(m.overflowY);
    await p.keyboard.press("Escape"); await p.context().close();
  });
});

describe("Compact section menu trigger", () => {
  it("at 320px with 200% text a one-word label that fits is not broken inside the word", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 320, height: 700 }, { touch: true, zoom: 200 });
    const t = p.getByRole("button", { name: /Probe section — currently Auditoriums/ });
    const m = await t.evaluate((b) => { const span = b.querySelector("span")!; const lh = parseFloat(getComputedStyle(span).lineHeight); return { lines: Math.round(span.getBoundingClientRect().height / lh), right: b.getBoundingClientRect().right }; });
    expect(m.lines, "one line: the word is kept whole").toBe(1);
    expect(m.right).toBeLessThanOrEqual(320.5);
    await p.context().close();
  });
});

// R1 M1 (Codex review 04-12): a long confirmation title must be readable with the keyboard. The title, description and body are one scroll region; it joins
// the dialog's Tab cycle (named, visible focus) only while it overflows, and native Arrow/Page keys scroll it. Openers are real buttons pressed with Enter.
async function openWith(p: Page, id: string) { await p.locator(id).focus(); await p.keyboard.press("Enter"); await p.getByRole("alertdialog").waitFor(); await p.waitForTimeout(450); }
const active = (p: Page) => p.evaluate(() => ({ tag: document.activeElement?.tagName, text: (document.activeElement?.textContent ?? "").trim().slice(0, 40), region: !!document.activeElement?.hasAttribute("data-confirm-body"), id: document.activeElement?.id }));
// Native key scrolling may animate; read the position only once it has stopped moving (semantic settle, not a fixed delay).
const settled = (p: Page) => p.locator("[data-confirm-body]").evaluate((e) => new Promise<{ top: number; client: number; scrollH: number }>((done) => { let prev = -1; const tick = () => { const t = e.scrollTop; if (t === prev) done({ top: t, client: e.clientHeight, scrollH: e.scrollHeight }); else { prev = t; requestAnimationFrame(() => requestAnimationFrame(tick)); } }; tick(); }));
const buttonsInside = (p: Page) => p.getByRole("alertdialog").evaluate((el) => [...el.querySelectorAll("button")].every((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.left >= 0 && r.right <= innerWidth + 0.5; }));
describe("ConfirmDialog: long title is readable with the keyboard (R1 M1)", () => {
  for (const size of [{ width: 320, height: 700 }, { width: 390, height: 844 }]) {
    it(`${size.width}px, 200% text: safe initial focus, Tab reaches the scroll region, keys scroll through the whole title and body, nothing is confirmed, Escape returns focus`, async (ctx) => {
      if (SKIP(ctx)) return; const p = await page(size, { touch: true, zoom: 200 });
      await openWith(p, "#open-long");
      expect((await active(p)).text).toBe("Cancel");
      const region = p.locator("[data-confirm-body]");
      expect(await region.getAttribute("data-scrolls")).toBe("");
      expect(await region.getAttribute("tabindex")).toBe("0");
      expect(await region.evaluate((e) => e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby")!)?.textContent)).toContain("Annual Leadership and Volunteer Appreciation Gathering 2027");
      const h2 = await p.getByRole("alertdialog").locator("h2").evaluate((e) => ({ clipped: e.scrollHeight > e.clientHeight + 1, overflow: getComputedStyle(e).overflowY }));
      expect(h2.clipped, "the title itself is never a clipped box").toBe(false);
      let reached = false; for (let i = 0; i < 4 && !reached; i++) { await p.keyboard.press("Tab"); reached = (await active(p)).region; }
      expect(reached, "Tab reaches the scroll region").toBe(true);
      const ring = await region.evaluate((e) => getComputedStyle(e).boxShadow); expect(ring).not.toBe("none");
      const m0 = await region.evaluate((e) => { const t = e.querySelector("h2")!; return { top: e.scrollTop, titleBottom: t.offsetTop + t.offsetHeight, client: e.clientHeight, scrollH: e.scrollHeight }; });
      expect(m0.top).toBe(0); // the start of the title is in view first
      let last = -1; let titleSeenToEnd = false;
      for (let i = 0; i < 60; i++) { await p.keyboard.press("ArrowDown"); const s = await settled(p); if (s.top + s.client >= m0.titleBottom - 1) titleSeenToEnd = true; if (s.top === last) break; last = s.top; }
      const end = await settled(p);
      expect(titleSeenToEnd, "the whole title passed through view").toBe(true);
      expect(end.top + end.client, "keyboard scrolled to the end of the body").toBeGreaterThanOrEqual(end.scrollH - 1);
      expect(await buttonsInside(p)).toBe(true);
      expect(await p.evaluate(() => window.__confirms)).toBe(0);
      await p.keyboard.press("Escape"); await expect(p.getByRole("alertdialog")).toHaveCount(0);
      await p.waitForFunction(() => document.activeElement?.id === "open-long");
      expect(await p.evaluate(() => window.__confirms)).toBe(0);
      await p.context().close();
    });
  }
  for (const [label, size, zoom] of [["390px phone, normal text", { width: 390, height: 844 }, 0], ["desktop 1280", { width: 1280, height: 800 }, 0]] as const) {
    it(`short title, ${label}: no extra tab stop when everything fits; Tab cycles the two actions; Escape returns focus`, async (ctx) => {
      if (SKIP(ctx)) return; const p = await page(size, { touch: size.width < 800, zoom });
      await openWith(p, "#open-short");
      expect((await active(p)).text).toBe("Cancel");
      expect(await p.locator("[data-confirm-body]").getAttribute("tabindex")).toBeNull();
      const stops: string[] = []; for (let i = 0; i < 4; i++) { await p.keyboard.press("Tab"); const a = await active(p); stops.push(a.region ? "REGION" : a.text); }
      expect(stops).toEqual(["Delete event", "Cancel", "Delete event", "Cancel"]);
      expect(await p.evaluate(() => window.__confirms)).toBe(0);
      await p.keyboard.press("Escape"); await p.waitForFunction(() => document.activeElement?.id === "open-short");
      await p.context().close();
    });
  }
  it("320px, 200% text, short title: the description alone overflows there, so the region is reachable and scrolls to its end", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 320, height: 700 }, { touch: true, zoom: 200 });
    await openWith(p, "#open-short");
    const region = p.locator("[data-confirm-body]");
    if ((await region.getAttribute("data-scrolls")) === "") {
      let reached = false; for (let i = 0; i < 4 && !reached; i++) { await p.keyboard.press("Tab"); reached = (await active(p)).region; }
      expect(reached).toBe(true); await p.keyboard.press("End"); const e = await settled(p); expect(e.top + e.client).toBeGreaterThanOrEqual(e.scrollH - 1);
    } else expect(await region.getAttribute("tabindex")).toBeNull();
    await p.keyboard.press("Escape"); await p.waitForFunction(() => document.activeElement?.id === "open-short");
    await p.context().close();
  });
  it("desktop 1280, long title: it fits, so no extra tab stop and the same two-action cycle", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 1280, height: 800 });
    await openWith(p, "#open-long");
    expect(await p.locator("[data-confirm-body]").getAttribute("tabindex")).toBeNull();
    await p.keyboard.press("Tab"); expect((await active(p)).text).toBe("Delete event");
    await p.keyboard.press("Escape"); await p.waitForFunction(() => document.activeElement?.id === "open-long");
    await p.context().close();
  });
  it("320px, 200% text, long body with a typed confirmation: region and field are both reachable, Delete stays disabled until typed, nothing is confirmed", async (ctx) => {
    if (SKIP(ctx)) return; const p = await page({ width: 320, height: 700 }, { touch: true, zoom: 200 });
    await openWith(p, "#open-typed");
    expect((await active(p)).text).toBe("Cancel");
    const seen = new Set<string>(); for (let i = 0; i < 6; i++) { await p.keyboard.press("Tab"); const a = await active(p); seen.add(a.region ? "REGION" : a.tag === "INPUT" ? "INPUT" : a.text); }
    expect(seen.has("REGION")).toBe(true); expect(seen.has("INPUT")).toBe(true); expect(seen.has("Delete event")).toBe(false); // disabled until typed
    expect(await buttonsInside(p)).toBe(true);
    await p.getByRole("textbox").focus(); await p.keyboard.type("DELETE");
    await expect(p.getByRole("alertdialog").getByRole("button", { name: "Delete event" })).toBeEnabled();
    expect(await p.evaluate(() => window.__confirms)).toBe(0);
    await p.keyboard.press("Escape"); await p.waitForFunction(() => document.activeElement?.id === "open-typed");
    expect(await p.evaluate(() => window.__confirms)).toBe(0);
    await p.context().close();
  });
});
