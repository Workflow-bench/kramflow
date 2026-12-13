// Proves which face a mounted run actually renders. Without this, a run meant to use the app's font could fall back to the
// system font and still pass.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";

let browser: Browser | null = null;
beforeAll(async () => { browser = await chromium.launch(process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : undefined).catch(() => null); }, 60_000);
afterAll(async () => { await browser?.close(); });

describe(`mounted font: ${process.env.QA_FONT ?? "system fallback"}`, () => {
  it("defines --font-inter exactly when QA_FONT asks for a face", async (ctx) => {
    if (!browser) return ctx.skip();
    const page = await browser.newPage();
    // A real navigation, as the harness does: init scripts (where the face is defined) do not run for setContent.
    await page.goto("data:text/html,<p style=\"font:16px var(--font-inter, sans-serif)\">Il1 Wm 0123</p>");
    const seen = await page.evaluate(async () => {
      await document.fonts.ready;
      return { variable: getComputedStyle(document.documentElement).getPropertyValue("--font-inter").trim(), loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/["']/g, "")) };
    });
    await page.close();
    const wanted = { inter: "'QaInter'", arial: "Arial" }[process.env.QA_FONT ?? ""] ?? "";
    expect(seen.variable).toBe(wanted);
    if (process.env.QA_FONT === "inter") expect(seen.loaded).toContain("QaInter");
  });
});
