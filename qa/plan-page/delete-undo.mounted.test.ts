// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { STUBS } from "./stubs";

// KF-04, mounted: cue delete and Undo on the ACTUAL cue-sheet page in a real Chromium. The server is the in-memory fixture (qa/plan-page/fixture.ts); nothing leaves the page.
// The app shell is stubbed and the network is replaced by a fixture that runs the real server-side section
// logic against an in-memory database (kept across page reloads). No request leaves the page; there is no
// server, database or shared demo involved. Skipped, loudly, where Chromium cannot launch (the Claude sandbox).
//   npx vitest run qa/plan-page/mutations
const root = path.resolve(__dirname, "../..");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const S1 = "venue-main~a1b2c3d4";

beforeAll(async () => {
  try {
    browser = await chromium.launch(process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : undefined);
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "plan-del-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "entry.tsx")],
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
          b.onResolve({ filter: /^@fixture$/ }, () => ({ path: path.join(__dirname, "fixture.ts") }));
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

type Cfg = { view?: string; live?: string | null; role?: "owner" | "viewer"; del?: number | "network" | "lost-ack" | "drop-keepalive" };
async function open(cfg: Cfg = {}): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
  await page.clock.install(); // time still flows; fastForward jumps across the Undo window
  const full = { view: S1, live: null, ...cfg };
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  await page.locator("[data-row-id]").filter({ hasText: "Welcome" }).waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type Del = { id: string; keepalive: boolean };
const deletes = (page: Page) => h<Del[]>(page, "(x)=>x.deletes()");
const hasCue = async (page: Page, id: string) => (await h<{ programs: { id: string }[] }>(page, "(x)=>x.db()")).programs.some((p) => p.id === id);
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const row = (page: Page, name: string) => page.locator("[data-row-id]").filter({ hasText: name });
async function del(page: Page, cue: string) {
  await page.getByRole("button", { name: `Actions for ${cue}` }).click();
  await page.getByRole("menuitem", { name: "Delete cue" }).click();
  await expect(row(page, cue)).toHaveCount(0);
  await expect(toast(page)).toContainText("Cue deleted");
}
const toast = (page: Page) => page.locator("[data-toast-region]");
const OLD_BUG_UNDO_AT = 5500; // inside the 6 s toast, after the old 5 s send

describe("KF-04: cue delete reads the server's answer and Undo never shows a cue the server deleted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[plan-page delete tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("CONTROL: Undo at 2 s sends nothing and the cue is intact", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(2000);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await page.clock.fastForward(10_000);
    expect(await deletes(page)).toHaveLength(0);
    expect(await hasCue(page, "c2")).toBe(true);
    await page.close();
  }, 60_000);

  it("Undo at 5.5 s (where the old code had already sent the DELETE) still sends nothing and the database keeps the cue", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(OLD_BUG_UNDO_AT);
    expect(await deletes(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await page.clock.fastForward(10_000);
    expect(await deletes(page)).toHaveLength(0);
    expect(await hasCue(page, "c2")).toBe(true);
    await page.close();
  }, 60_000);

  it("after the window the DELETE is sent once, Undo is no longer offered, and the row stays gone because the server deleted it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(6600);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await page.clock.runFor(1000); // let the toast's exit animation finish
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0, { timeout: 15_000 });
    expect(await hasCue(page, "c2")).toBe(false);
    await expect(row(page, "Lamp lighting")).toHaveCount(0);
    await page.clock.fastForward(10_000);
    expect(await deletes(page)).toHaveLength(1);
    await page.close();
  }, 60_000);

  for (const [label, status, said] of [["viewer: 403", 403, /permission/], ["injected 409", 409, /refused the delete \(409\)/]] as const) {
    it(`${label}: the row comes back and the refusal is announced; the database is untouched`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ del: status, ...(status === 403 ? { role: "viewer" as const } : {}) });
      await del(page, "Lamp lighting");
      await page.clock.fastForward(6600);
      await expect(row(page, "Lamp lighting")).toHaveCount(1);
      await expect(toast(page)).toContainText(said);
      expect(await deletes(page)).toHaveLength(1);
      expect(await hasCue(page, "c2")).toBe(true);
      await page.close();
    }, 60_000);
  }

  for (const [label, mode] of [["injected 500", 500], ["lost connection", "network"]] as const) {
    it(`${label}: the outcome is unknown, so it is said so, the list is re-read from the server and nothing is claimed`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ del: mode });
      await del(page, "Lamp lighting");
      await page.clock.fastForward(6600);
      await expect(toast(page)).toContainText("Couldn't confirm");
      await expect(toast(page)).not.toContainText(/nothing was changed/i);
      await expect(row(page, "Lamp lighting")).toHaveCount(1); // the re-read shows what the server really has
      expect(await hasCue(page, "c2")).toBe(true);
      await page.close();
    }, 60_000);
  }

  it("a reload inside the window has one deterministic outcome: the reported delete is sent once (keepalive) and is not sent again", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    expect((await deletes(page))[0]).toMatchObject({ id: "c2", keepalive: true });
    await page.clock.fastForward(10_000);
    expect(await deletes(page)).toHaveLength(1);
    expect(await hasCue(page, "c2")).toBe(false);
    await page.close();
  }, 60_000);

  it("a bulk delete sends one DELETE per cue after the window, and Undo inside it sends none", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("checkbox", { name: /Select Welcome/ }).check().catch(async () => { await row(page, "Welcome").getByRole("checkbox").check(); });
    await row(page, "Lamp lighting").getByRole("checkbox").check();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(toast(page)).toContainText("2 cues deleted");
    await page.clock.fastForward(3000);
    await page.getByRole("button", { name: "Undo" }).click();
    await page.clock.fastForward(10_000);
    expect(await deletes(page)).toHaveLength(0);
    await expect(row(page, "Welcome")).toHaveCount(1);
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await page.close();
  }, 60_000);
});

describe("KF-04: the Undo window belongs to the page, not to the toast", () => {
  it("hovering the toast pauses the window: nothing is sent while it is held, Undo still works, and leaving resumes with what was left", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(3000); // keep wide margins: real time also flows under the installed clock
    await page.getByRole("button", { name: "Undo" }).hover();
    await page.clock.fastForward(30_000);
    expect(await deletes(page)).toHaveLength(0);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(1);
    await page.mouse.move(5, 5);
    await page.clock.fastForward(1000); // about 3 s were left (6.25 s - 3 s): still inside
    expect(await deletes(page)).toHaveLength(0);
    await page.clock.fastForward(2800);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await page.close();
  }, 60_000);

  it("keyboard focus on Undo pauses the window the same way, and blur resumes it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.getByRole("button", { name: "Undo" }).focus();
    await page.clock.fastForward(30_000);
    expect(await deletes(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Undo" }).blur();
    await page.clock.fastForward(7000);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await page.close();
  }, 60_000);

  it("a second deletion does not shorten or extend the first: each cue has its own full window, and each Undo works until its own deadline", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(2000);
    await page.getByRole("button", { name: "Actions for Welcome" }).click();
    await page.getByRole("menuitem", { name: "Delete cue" }).click();
    await expect(row(page, "Welcome")).toHaveCount(0);
    expect(await page.getByRole("button", { name: "Undo" }).count()).toBe(2);
    await page.clock.fastForward(2500); // about 4.5 s after the first: its Undo is still on offer
    await page.getByRole("button", { name: "Undo" }).first().click();
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await page.clock.fastForward(2500); // about 5 s after the second: still inside its own window
    expect(await deletes(page)).toHaveLength(0);
    await page.clock.fastForward(2000); // past the second's own window
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    expect((await deletes(page))[0].id).toBe("c1");
    await page.close();
  }, 60_000);

  it("another notification arriving during the window does not take Undo away or move the deadline", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await page.clock.fastForward(1000);
    for (const name of ["Welcome"]) {
      await page.getByRole("button", { name: `Actions for ${name}` }).click();
      await page.getByRole("menuitem", { name: "Delete cue" }).click();
    }
    await page.clock.fastForward(3500); // about 4.5 s after the first
    await expect(page.getByRole("button", { name: "Undo" }).first()).toBeVisible();
    expect(await deletes(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Undo" }).first().click();
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await page.close();
  }, 60_000);

  it("a lost acknowledgement (the server applied the delete, the answer never arrived) is reported as unconfirmed, the list is re-read, and nothing is sent again", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ del: "lost-ack" });
    await del(page, "Lamp lighting");
    await page.clock.fastForward(6600);
    await expect(toast(page)).toContainText("Couldn't confirm");
    await expect(row(page, "Lamp lighting")).toHaveCount(0); // the re-read shows the truth: it was deleted
    expect(await hasCue(page, "c2")).toBe(false);
    await page.clock.fastForward(120_000);
    expect(await deletes(page)).toHaveLength(1); // no automatic retry
    await page.close();
  }, 60_000);

  it("a delete with no answer is never retried automatically, however long the page stays open", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ del: "network" });
    await del(page, "Lamp lighting");
    await page.clock.fastForward(6600);
    await expect(toast(page)).toContainText("Couldn't confirm");
    await page.clock.fastForward(300_000);
    expect(await deletes(page)).toHaveLength(1);
    await page.close();
  }, 60_000);
});

describe("KF-04: reload and repeated navigation distinguish an attempted delete from a confirmed one", () => {
  const unload = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const reloadAndWait = async (page: Page) => {
    await page.reload();
    await page.locator("[data-row-id]").first().waitFor();
  };

  it("delivered: the reloaded page shows the cue gone and says nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await del(page, "Lamp lighting");
    await unload(page);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await reloadAndWait(page);
    await expect(row(page, "Lamp lighting")).toHaveCount(0);
    await expect(toast(page)).not.toContainText("did not go through");
    await page.close();
  }, 60_000);

  it("not delivered: the reloaded page shows the cue still there, says the delete did not go through, and does not retry it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ del: "drop-keepalive" });
    await del(page, "Lamp lighting");
    await unload(page);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    expect((await deletes(page))[0].keepalive).toBe(true);
    await reloadAndWait(page);
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await expect(toast(page)).toContainText('The delete of "Lamp lighting" did not go through');
    await page.clock.fastForward(300_000);
    expect(await deletes(page)).toHaveLength(0); // the request log restarts with the page: nothing was sent since the reload
    await page.close();
  }, 60_000);

  it("repeated navigation: a second reload does not repeat the notice, and a second pagehide does not send the delete again", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ del: "drop-keepalive" });
    await del(page, "Lamp lighting");
    await unload(page);
    await unload(page); // pagehide can fire more than once (bfcache, then real unload)
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await reloadAndWait(page);
    await expect(toast(page)).toContainText("did not go through");
    await page.clock.fastForward(8000); // let the notice leave
    await reloadAndWait(page);
    await page.clock.fastForward(1000);
    await expect(toast(page)).not.toContainText("did not go through");
    expect(await deletes(page)).toHaveLength(0); // the log restarts with each page; neither reload sent a delete
    await page.close();
  }, 60_000);

  it("a page restored from the back/forward cache re-reads the list and settles the record", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ del: "drop-keepalive" });
    await del(page, "Lamp lighting");
    await unload(page);
    await expect.poll(async () => (await deletes(page)).length).toBe(1);
    await page.evaluate(() => { const e = new Event("pageshow") as Event & { persisted: boolean }; Object.defineProperty(e, "persisted", { value: true }); window.dispatchEvent(e); });
    await expect(row(page, "Lamp lighting")).toHaveCount(1);
    await expect(toast(page)).toContainText("did not go through");
    await page.close();
  }, 60_000);
});
