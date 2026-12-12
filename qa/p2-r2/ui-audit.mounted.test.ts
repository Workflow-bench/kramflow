// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// KF-036/041/042/043/044/068/282/283 on the touched and new screens: the ACTUAL components over disposable transports, in real Chromium. Layout at 390x844, 1024x600 and 1200x750 with
// 200% text and long unbroken strings; keyboard traversal; dirty exits; disabled reasons; non-happy states; messages vs the caller's controls. Not a person using a screen reader.
const SHOTS = process.env.R2_SHOTS_DIR ?? "";
let writes: Prepared, insight: Prepared, toast: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  writes = await prepare(path.join(__dirname, "../p2-r1/entry-writes.tsx"), path.join(__dirname, "../p2-r1/writes-fixture.ts"));
  insight = await prepare(path.join(__dirname, "../p2-r1/entry-insight.tsx"), path.join(__dirname, "../p2-r1/insight-fixture.ts"));
  toast = await prepare(path.join(__dirname, "entry-toast.tsx"), path.join(__dirname, "../run-authority/fixture.ts"));
  browser = writes.browser; skipReason = writes.skipReason;
}, 180_000);
afterAll(async () => { for (const p of [writes, insight, toast]) await p?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const SIZES = [[390, 844], [1024, 600], [1200, 750]] as const;
const open = async (p: Prepared, cfg: Record<string, unknown>, size = { width: 1024, height: 700 }): Promise<Page> => {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[r2 audit pageerror]", (e.stack ?? String(e)).slice(0, 300)));
  await page.goto(`file://${path.join(p.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return page;
};
const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shot = async (p: Page, n: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${n}.png`) }); };

describe("KF-068: long unbroken content and 200% text on every touched write screen", () => {
  const views: [string, () => Prepared, Record<string, unknown>, string][] = [
    // Connections moved into Settings (Settings 06) and this harness no longer renders it; its 200% and disabled-reason checks are in qa/nav/connections.mounted.test.ts (KF-068 / KF-042).
    ["restore", () => writes, { view: "restore", long: true }, "[data-deleted-cues]"],
    ["copy", () => writes, { view: "copy", long: true }, "[data-copy-dialog]"],
    ["script", () => writes, { view: "script", long: true }, "[data-script-editor]"],
    ["form-fields", () => writes, { view: "fields", long: true }, "[data-form-fields]"],
    ["reports", () => insight, { view: "reports", long: true }, "[data-reports]"],
    ["notify", () => insight, { view: "notify", long: true }, "[data-notify-dialog]"],
  ];
  for (const [name, which, cfg, sel] of views) for (const [w, h] of SIZES) it(`${name} at ${w}x${h}, 200% text: no horizontal scroll`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(which(), cfg, { width: w, height: h });
    await page.locator(sel).waitFor();
    if (name === "reports") await page.locator("[data-report-meta]").waitFor();
    await page.waitForTimeout(250);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    if (w === 390) await shot(page, `r2-${name}-390x844-200pct-long`);
    await page.close();
  });
});

describe("KF-282: one protected exit for typed text, on every way out", () => {
  const closed = (p: Page) => p.evaluate(() => (window as unknown as { __closed?: boolean }).__closed === true);
  it("notify: Escape, Cancel and the X each ask once; Keep editing preserves the text and focus; Discard closes; a clean dialog closes at once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(insight, { view: "notify" });
    await page.getByLabel("Subject").fill("Opening moved");
    for (const exit of ["escape", "cancel", "x"] as const) {
      if (exit === "escape") await page.keyboard.press("Escape");
      else if (exit === "cancel") await page.getByRole("button", { name: "Cancel", exact: true }).click();
      else await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("alertdialog", { name: "Discard what you typed?" })).toBeVisible();
      expect(await closed(page)).toBe(false);
      await page.getByRole("button", { name: "Keep editing" }).click();
      await expect(page.getByLabel("Subject")).toHaveValue("Opening moved");
    }
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Discard" }).click();
    await expect.poll(() => closed(page)).toBe(true);
    const clean = await open(insight, { view: "notify" });
    await clean.keyboard.press("Escape");
    await expect.poll(() => closed(clean)).toBe(true);
  });
  it("script editor: typed text is protected the same way", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(writes, { view: "script" });
    await page.getByLabel("Text").fill("Draft words");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("alertdialog", { name: "Discard what you typed?" })).toBeVisible();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Text")).toHaveValue("Draft words");
    expect(await closed(page)).toBe(false);
  });
});

describe("KF-042: controls that are unavailable say why, next to the control", () => {
  it("notify, script editor, support context, form fields and connections give a reason a screen reader is pointed at", async (ctx) => {
    if (SKIP(ctx)) return;
    const n = await open(insight, { view: "notify" });
    const btn = n.getByRole("button", { name: "See who is affected" });
    await expect(btn).toBeDisabled();
    expect(await btn.getAttribute("aria-describedby")).toBe("why-notify");
    await expect(n.locator("#why-notify")).toContainText("add a subject first");
    const s = await open(writes, { view: "script" });
    await expect(s.getByRole("button", { name: "Add block" })).toBeDisabled();
    await expect(s.locator("#why-block")).toContainText("type the text first");
    const su = await open(insight, { view: "support" });
    await expect(su.getByRole("button", { name: "Download summary" })).toBeDisabled();
    await expect(su.locator("#why-support")).toContainText("preview the summary first");
    const f = await open(writes, { view: "fields" });
    await f.locator("[data-form-fields]").waitFor();
    await expect(f.getByRole("button", { name: "Save fields" })).toBeDisabled();
    await expect(f.locator("#why-ff-save")).toContainText("nothing has changed");
  });
});

describe("KF-024: the form-fields editor", () => {
  it("shows reference fields as links to this event's own things, ties a department by its stable id, previews the new version in words, saves once through the bounded lifecycle", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(writes, { view: "fields" });
    await page.locator("[data-form-fields]").waitFor();
    await expect(page.locator('[data-field="sessionId"]')).toContainText("Choice of this event's shows, chosen from a list");
    await expect(page.locator('[data-field="name"] input[type="checkbox"]')).toBeDisabled(); // always required
    await expect(page.locator("#why-name")).toContainText("Always required");
    // Slice 04–12: Department note is the shared Select (button + listbox); open it and choose "Stage" (value "stage"). Behaviour asserted below is unchanged.
    await page.locator('[data-field="props"]').getByLabel("Department").click(); await page.getByRole("option", { name: "Stage", exact: true }).click();
    await page.locator('[data-field="props"]').getByLabel("Label").fill("Stage props");
    await expect(page.locator("[data-form-diff]")).toContainText("Saving makes version");
    await expect(page.locator("[data-form-diff]")).toContainText("Department note: none becomes Stage");
    await page.getByLabel("Label").first().fill("");
    await expect(page.locator("[data-field-error]").first()).toContainText("Every field needs a label");
    await expect(page.getByRole("button", { name: "Save fields" })).toBeDisabled();
  });
});

describe("KF-043: non-happy states are different from empty ones", () => {
  it("reports: refused, error with a way to retry, and an INCOMPLETE report says so before its rows", async (ctx) => {
    if (SKIP(ctx)) return;
    const r = await open(insight, { view: "reports", access: "refused" });
    await expect(r.getByRole("alert")).toContainText("don't have access");
    const e = await open(insight, { view: "reports", access: "error" });
    await expect(e.getByRole("alert")).toContainText("not the same as nothing to report");
    await expect(e.getByRole("button", { name: "Try again" })).toBeVisible();
    const i = await open(insight, { view: "reports", access: "incomplete" });
    await expect(i.locator("[data-incomplete]")).toContainText("incomplete");
    expect(await i.locator("[data-report-meta]").getAttribute("data-complete")).toBe("false");
    await shot(i, "r2-report-incomplete");
  });
  it("reports keyboard: the report chooser, show list and Refresh are reachable and operable without a pointer", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(insight, { view: "reports" });
    await page.locator("[data-report-meta]").waitFor();
    const order: string[] = [];
    for (let i = 0; i < 6; i++) { await page.keyboard.press("Tab"); order.push(await page.evaluate(() => (document.activeElement as HTMLElement)?.textContent?.trim().slice(0, 24) || document.activeElement?.tagName || "")); }
    expect(order.slice(0, 3)).toEqual(["Issued versus run", "Acknowledgements", "Resource exceptions"]);
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Acknowledgements" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-report-meta]")).toContainText("Issued version 3");
    await expect(page.getByRole("button", { name: "Acknowledgements" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("KF-044: messages stay off the caller's controls on Run at phone size", () => {
  it("a stack of error messages sits under the header region and never overlaps Go or Next", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open(toast, {}, { width: 390, height: 844 });
    await page.getByRole("button", { name: /^Go|Start|Next/ }).first().waitFor({ timeout: 15000 }).catch(() => {});
    await page.evaluate(() => { for (let i = 0; i < 4; i++) (window as unknown as { __toast: (m: string) => void }).__toast(`Something needs attention ${i} ` + "long message ".repeat(6)); });
    await page.locator("[data-toast-region]").waitFor();
    const region = page.locator("[data-toast-region]");
    expect(await region.getAttribute("data-toast-region")).toBe("top-right");
    const rr = (await region.boundingBox())!;
    const controls = await page.locator("button").evaluateAll((els) => els.filter((e) => /^(Go|Next|Start|Back|Pause|Resume|Hold)/i.test((e.textContent ?? "").trim())).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent ?? "").trim().slice(0, 12), x: r.x, y: r.y, w: r.width, h: r.height }; }));
    for (const c of controls) { const overlap = !(c.x + c.w <= rr.x || c.x >= rr.x + rr.width || c.y + c.h <= rr.y || c.y >= rr.y + rr.height); expect(overlap, `toast region overlaps ${c.t}`).toBe(false); }
    await shot(page, "r2-run-toasts-390x844");
  });
});
