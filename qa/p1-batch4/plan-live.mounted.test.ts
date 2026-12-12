// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { STUBS } from "../plan-page/stubs";

// Mounted tests of the ACTUAL Plan page (Add section, KF-019) in a real Chromium with REAL keystrokes.
// The app shell is stubbed and the network is replaced by a fixture that runs the real server-side section
// logic against an in-memory database (kept across page reloads). No request leaves the page; there is no
// server, database or shared demo involved. Skipped, loudly, where Chromium cannot launch (the Claude sandbox).
//   npx vitest run qa/plan-page
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.B4_SHOTS_DIR ?? "";
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const S1 = "venue-main~a1b2c3d4";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "plan-page-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "../plan-page/entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    logLevel: "silent",
    plugins: [
      {
        name: "alias",
        setup(b) {
          b.onResolve({ filter: /^(next\/navigation|@\/lib\/event-context|@\/lib\/store|@\/lib\/use-sessions|@\/lib\/use-control-lock|@\/components\/operator\/event-shell-header|@\/lib\/supabase\/client|\.\/supabase\/client|server-only)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[/supabase\/client$/.test(a.path) ? "@/lib/supabase/client" : a.path], loader: "js", resolveDir: root }));
          b.onResolve({ filter: /^@fixture$/ }, () => ({ path: path.join(__dirname, "../plan-page/fixture.ts") }));
          b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
        },
      },
    ],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 90_000);
afterAll(async () => {
  await browser?.close();
});

type Cfg = { view?: string; live?: string | null };
async function open(cfg: Cfg = {}, size = { width: 1024, height: 800 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  const full = { view: S1, live: S1, ...cfg };
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  await page.getByRole("button", { name: "Add cue" }).first().waitFor();
  return page;
}
const writes = (page: Page) => page.evaluate("window.__h.writes()") as Promise<string[]>;
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

describe("Plan page live-structure protection (Batch 4), mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[batch-4 plan-live mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("KF-070: a search that hides the cue on air pins it above the results, and clearing the search removes the pin", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect(page.locator("[data-pinned-live-row]")).toHaveCount(0);
    const search = page.getByRole("searchbox").or(page.getByPlaceholder(/Search/i)).first();
    await search.fill("Keynote");
    const pin = page.locator("[data-pinned-live-row]");
    await expect(pin).toBeVisible();
    await expect(pin).toContainText("On air now. This cue does not match your search.");
    await expect(pin).toContainText("Welcome");
    // the pinned row is not part of the result set, so it offers no selection box that bulk actions would silently skip
    await expect(pin.getByRole("checkbox")).toHaveCount(0);
    await expect(page.getByText("Keynote").first()).toBeVisible();
    // search results keep every cell in its own grid column: the title has real width and can be read
    const widths = (await page.evaluate(`Array.from(document.querySelectorAll('button[title]')).map(b => Math.round(b.getBoundingClientRect().width))`)) as number[];
    expect(widths.length).toBeGreaterThanOrEqual(2);
    for (const w of widths) expect(w).toBeGreaterThan(40);
    await shot(page, "b4-pinned-live-row");
    // a search that matches the live cue shows it once, in the results, not pinned as well
    await search.fill("Welcome");
    await expect(pin).toHaveCount(0);
    await search.fill("");
    await expect(pin).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("KF-070: with nothing live, a search pins nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ live: null });
    const search = page.getByRole("searchbox").or(page.getByPlaceholder(/Search/i)).first();
    await search.fill("Keynote");
    await expect(page.locator("[data-pinned-live-row]")).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("KF-049: moving another cue across the live cue asks first; Cancel sends nothing, Move sends one request", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Actions for Lamp lighting" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    const dlg = page.getByRole("alertdialog", { name: "Move a cue across the live position?" });
    await expect(dlg).toContainText("what comes next may change");
    await shot(page, "b4-move-live-confirm");
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toHaveCount(0);
    expect((await writes(page)).filter((w) => w.includes("/api/programs/move"))).toHaveLength(0);
    await page.getByRole("button", { name: "Actions for Lamp lighting" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await page.getByRole("alertdialog", { name: "Move a cue across the live position?" }).getByRole("button", { name: "Move", exact: true }).click();
    await expect.poll(async () => (await writes(page)).filter((w) => w.includes("/api/programs/move")).length).toBe(1);
    await page.close();
  }, 40_000);

  it("KF-049: with nothing live the same move goes straight through", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ live: null });
    await page.getByRole("button", { name: "Actions for Lamp lighting" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(async () => (await writes(page)).filter((w) => w.includes("/api/programs/move")).length).toBe(1);
    await expect(page.getByRole("alertdialog", { name: /Move/ })).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("KF-050: the cue form always says whether the edit is saved: no changes, then Unsaved changes after typing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ live: null });
    await page.getByRole("button", { name: "Edit Welcome" }).click();
    const status = page.locator("[data-save-status]");
    await expect(status).toHaveAttribute("data-save-status", "saved");
    await expect(status).toHaveText("No changes");
    await page.locator("form").getByRole("textbox").first().pressSequentially(" extra");
    await expect(status).toHaveAttribute("data-save-status", "unsaved");
    await expect(status).toHaveText("Unsaved changes");
    // it is a polite status region, not an interruption
    expect(await status.getAttribute("role")).toBe("status");
    expect(await status.getAttribute("aria-live")).toBe("polite");
    await shot(page, "b4-save-status");
    await page.close();
  }, 40_000);
});
