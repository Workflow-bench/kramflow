// Proves which face a mounted run actually renders. Without this, a run meant to use the app's font could fall back to the
// system font and still pass.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { prepare } from "../run-authority/build";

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

  // The variable being defined is not the face being drawn. Ask the browser which platform font actually painted the glyphs of a
  // real mounted page (the countdown, drawn by the app's own CSS), so a pass counted as "fallback" or as "Inter" is known to be
  // what it says.
  it("draws the face the run claims, on a real mounted page", async (ctx) => {
    if (!browser) return ctx.skip();
    const where = await prepare("../nav/entry-countdown.tsx", path.join(__dirname, "../run-authority/fixture.ts"));
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
      await page.goto(`file://${path.join(where.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ seconds: 504, over: false, size: "48px" }))}`);
      await page.locator("[data-countdown]").waitFor();
      await page.evaluate(async () => { await document.fonts.ready; });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const doc = await cdp.send("DOM.getDocument");
      const node = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "[data-countdown]" });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: node.nodeId });
      const info = await page.evaluate(() => ({ ua: navigator.userAgent, family: getComputedStyle(document.querySelector("[data-countdown]")!).fontFamily }));
      await page.close();
      const drawn = fonts.map((f) => f.familyName);
      // Recorded in the test output, so the CI log states what each pass really drew.
      process.stdout.write(`[font-evidence] QA_FONT=${process.env.QA_FONT ?? "(unset)"} drawn=${JSON.stringify(drawn)} stack=${info.family} ua=${info.ua}\n`);
      expect(drawn.length).toBeGreaterThan(0);
      const isInter = drawn.some((n) => /^(inter|qainter)/i.test(n));
      if (process.env.QA_FONT === "inter") expect(drawn).toEqual(["Inter"]);
      else if (process.env.QA_FONT === "arial") expect(drawn.some((n) => /^(arial|liberation sans|arimo)/i.test(n))).toBe(true);
      else expect(isInter, `the fallback pass drew ${JSON.stringify(drawn)}, which is Inter, so it is not a second face`).toBe(false);
    } finally { await where.close(); }
  }, 120_000);
});
