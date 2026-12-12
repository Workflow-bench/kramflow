// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";

// Batch 4 correction R1 (F1): overlapping display reads answered out of order, on the REAL useDisplayView, the REAL display engine poll loop,
// the REAL LinkInvalid and DisplayShell, in Chromium. The network is a deferred-response fixture; time is controlled. Not a real revocation test.
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.B4_SHOTS_DIR ?? "";
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const STUBS: Record<string, string> = { "server-only": "export {};" };
beforeAll(async () => {
  try { browser = await chromium.launch(); } catch (e) { skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`; return; }
  dir = mkdtempSync(path.join(tmpdir(), "b4-display-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "entry-display.tsx")], outfile: path.join(dir, "bundle.js"), bundle: true, format: "iife", jsx: "automatic", logLevel: "silent",
    nodePaths: [path.join(root, "node_modules")], define: { "process.env.NODE_ENV": '"development"' }, banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    plugins: [{ name: "alias", setup(b) {
      b.onResolve({ filter: /^server-only$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js", resolveDir: root }));
      b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
    } }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><body style="background:#0b0b0c;color:#f4f4f5"><div id="root"></div><script src="bundle.js"></script>');
}, 120_000);
afterAll(async () => { await browser?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1024, height: 700 } });
  page.on("pageerror", (e) => { throw e; });
  await page.goto(`file://${path.join(dir, "index.html")}`);
  await page.locator("[data-meta]").waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`window.__h.${expr}`) as Promise<T>;
const meta = (page: Page) => page.locator("[data-meta]").innerText();
const title = (page: Page) => page.locator("[data-title]");
const settle = (page: Page) => page.waitForTimeout(150);
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
/** Start poll 0 (pending), then a later poll 1 (pending): two overlapping reads for the same token. */
async function twoReads(page: Page) {
  await expect.poll(() => h<number>(page, "count()")).toBe(1);
  await h(page, "tick()");
  await expect.poll(() => h<number>(page, "count()")).toBe(2);
}

describe("display polling order (F1), real hook, real display, deferred transport", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[batch-4 display-poll mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("the two halves share one real request per tick (coalescing preserved)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    expect(await h<{ url: string }[]>(page, "list()")).toHaveLength(1);
    await page.close();
  }, 30_000);

  it("a NEWER success then an OLDER one: the newer cue and version stay, and the label stays tied to them", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await twoReads(page);
    await h(page, "ok(1, 'NEW CUE', 2, true)");
    await expect(title(page)).toHaveText("NEW CUE");
    expect(await meta(page)).toContain("ver=2");
    await h(page, "ok(0, 'OLD CUE', 1, false)");
    await settle(page);
    await expect(title(page)).toHaveText("NEW CUE");
    expect(await meta(page)).toContain("ver=2");
    expect(await meta(page)).toContain("conn=connected");
    await expect(page.locator("[data-output-status]")).toContainText("issued version 2");
    // the engine half took the newer slice too
    expect(await page.locator("[data-engine]").innerText()).toBe('{"general":true}');
    await page.close();
  }, 30_000);

  for (const reason of ["revoked", "expired", "not_found"]) {
    it(`a NEWER ${reason} answer is terminal: an older success cannot bring the show back, polling stops, the engine half stays shut`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open();
      await twoReads(page);
      await h(page, `refuse(1, '${reason}')`);
      await expect(page.locator("main", { hasText: /link/i }).first()).toBeVisible();
      expect(await meta(page)).toContain(`access=${reason}`);
      expect(await h<number>(page, "intervalsLive()")).toBe(0);
      if (reason === "revoked") await shot(page, "b4r1-revoked-before-late-success");
      await h(page, "ok(0, 'OLD PRIVATE SHOW CONTENT', 1, true)");
      await settle(page);
      expect(await meta(page)).toContain(`access=${reason}`);
      await expect(title(page)).toHaveCount(0);
      await expect(page.getByText("OLD PRIVATE SHOW CONTENT")).toHaveCount(0);
      expect(await page.locator("[data-engine]").innerText()).toBe("{}");
      // later ticks make no new requests
      const before = await h<number>(page, "count()");
      await h(page, "tick()");
      await settle(page);
      expect(await h<number>(page, "count()")).toBe(before);
      if (reason === "revoked") await shot(page, "b4r1-revoked-after-late-success");
      await page.close();
    }, 30_000);
  }

  it("after a refusal, a late FAILURE and a late server error change nothing either", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await twoReads(page);
    await h(page, "refuse(1, 'revoked')");
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await h(page, "fail(0)");
    await settle(page);
    expect(await meta(page)).toContain("access=revoked");
    expect(await meta(page)).toContain("conn=connected");
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await page.close();
  }, 30_000);

  it("transient outage keeps the last good content with reconnecting then disconnected, and recovery restores it when authorized", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, "ok(0, 'GOOD', 1)");
    await expect(title(page)).toHaveText("GOOD");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2);
    await h(page, "fail(1)");
    await expect.poll(() => meta(page)).toContain("conn=reconnecting");
    await expect(title(page)).toHaveText("GOOD");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(3);
    await h(page, "serverError(2)");
    await expect.poll(() => meta(page)).toContain("conn=disconnected");
    await expect(title(page)).toHaveText("GOOD");
    await expect(page.locator("[data-output-status]")).toContainText(/Disconnected/);
    expect(await meta(page)).toContain("access=none");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(4);
    await h(page, "ok(3, 'BACK', 2)");
    await expect(title(page)).toHaveText("BACK");
    expect(await meta(page)).toContain("conn=connected");
    expect(await meta(page)).toContain("ver=2");
    await page.close();
  }, 40_000);

  it("a late FAILURE from an older read does not turn a newer success into 'reconnecting'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await twoReads(page);
    await h(page, "ok(1, 'FRESH', 3)");
    await expect(title(page)).toHaveText("FRESH");
    await h(page, "fail(0)");
    await settle(page);
    expect(await meta(page)).toContain("conn=connected");
    await expect(title(page)).toHaveText("FRESH");
    await page.close();
  }, 30_000);

  it("a HUNG read does not freeze later reads: a later revocation still lands, and the hung read is given up on", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await twoReads(page);              // read 0 never answers
    await h(page, "refuse(1, 'revoked')");
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await h(page, "timeoutAll()");     // the transport gives up on read 0
    await settle(page);
    expect((await h<{ aborted: boolean }[]>(page, "list()"))[0].aborted).toBe(true);
    await expect(page.getByText("This link is no longer valid")).toBeVisible();
    await page.close();
  }, 30_000);

  it("a hung first read is given up on, counted as a failure, and the next read recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, "timeoutAll()");
    await expect.poll(() => meta(page)).toContain("conn=reconnecting");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2);
    await h(page, "ok(1, 'RECOVERED', 1)");
    await expect(title(page)).toHaveText("RECOVERED");
    expect(await meta(page)).toContain("conn=connected");
    await page.close();
  }, 30_000);

  it("changing the token shows nothing from the old one, and an answer for the old token that arrives late is ignored", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect.poll(() => h<number>(page, "count()")).toBe(1);
    await h(page, "ok(0, 'A CONTENT', 1)");
    await expect(title(page)).toHaveText("A CONTENT");
    await h(page, "tick()"); await expect.poll(() => h<number>(page, "count()")).toBe(2); // another A read, pending
    await page.locator("#to-b").click();
    await expect(title(page)).toHaveText("Waiting for initial response");
    expect(await meta(page)).toContain("ver=none");
    await expect.poll(() => h<number>(page, "count()")).toBe(3); // B's first read
    await h(page, "ok(1, 'A LATE', 9)");                          // A's late answer
    await settle(page);
    await expect(title(page)).toHaveText("Waiting for initial response");
    await h(page, "ok(2, 'B CONTENT', 4)");
    await expect(title(page)).toHaveText("B CONTENT");
    expect(await meta(page)).toContain("ver=4");
    await page.close();
  }, 30_000);

  it("after the display is removed, a late answer does nothing (no error, no new requests)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await twoReads(page);
    await page.locator("#unmount").click();
    await expect.poll(() => h<number>(page, "intervalsLive()")).toBe(0);
    await h(page, "ok(0, 'LATE', 1)");
    await h(page, "refuse(1, 'revoked')");
    await settle(page);
    expect(await h<number>(page, "count()")).toBe(2);
    await page.close();
  }, 30_000);
});
