// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import { prepare, type Prepared } from "../run-authority/build";

// R1 F5 / F6, mounted: the REAL Records screen (StrictMode, real mutation tracker, real identity primitives, real server record logic over the in-memory model) behind a disposable
// transport that can lose an answer after committing, never deliver, stall a body, corrupt a 2xx or answer 5xx. Not a database, RLS, realtime or multi-device proof.
const SHOTS = process.env.R1_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts"));
  browser = prepared.browser;
  skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Cfg = { userId?: string; role?: "manager" | "viewer"; kind?: string; legacy?: boolean; seed?: Record<string, unknown>[] };
async function open(cfg: Cfg = {}, size = { width: 1024, height: 900 }, clock = false): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  if (clock) await page.clock.install();
  page.on("pageerror", (e) => console.warn("[r1 pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("[data-records]").waitFor();
  return page;
}
const h = <T = unknown>(page: Page, expr: string) => page.evaluate(`window.__h.${expr}`) as Promise<T>;
const shot = async (page: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
type Log = { method: string; url: string; body: { id?: string; data?: { title?: string } } | null; status: number }[];
const creates = async (page: Page) => ((await h<Log>(page, "log()")).filter((c) => c.method === "POST"));
const add = (page: Page) => page.getByRole("button", { name: /^(Add task|Waiting for an answer…)$/ });
const title = (page: Page) => page.getByLabel("Task *");
const BAD = /Not sent|not saved on the server|It was not saved/i;

describe("F5: unknown outcomes on the Records screen", () => {
  it("a committed-but-lost answer is called unknown (never 'not sent'), Add stays blocked, and a deliberate exact replay creates NO second record", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await title(page).waitFor();
    await h(page, "mode.lose = 1");
    await title(page).fill("Call the venue");
    await add(page).click();
    const n = page.locator("[data-mutation-attempt]");
    await expect(n).toHaveAttribute("data-phase", "unknown");
    await expect(n).toContainText("may or may not have been applied");
    expect(await page.locator("main").innerText()).not.toMatch(BAD);
    await expect(add(page)).toBeDisabled();
    expect(await h<unknown[]>(page, "records()")).toHaveLength(1); // the server DID commit
    await shot(page, "r1-records-lost-answer-1024x900");
    await page.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(page.locator("[data-mutation-attempt]")).toContainText("lists this task now");
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("main")).toContainText("the server confirmed it");
    expect(await h<unknown[]>(page, "records()")).toHaveLength(1);
    const ps = await creates(page);
    expect(ps).toHaveLength(2);
    expect(ps[0].body?.id).toBe(ps[1].body?.id);
    expect(await h<unknown[]>(page, "rows('object_history')")).toHaveLength(0); // the fixture records no history; the route test proves one audit entry on replay
  });
  it("a request that never arrived stays unknown, Check says it cannot prove that, and replay then creates exactly one record", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.drop = 1");
    await title(page).fill("Order gaffer tape");
    await add(page).click();
    await expect(page.locator("[data-mutation-attempt]")).toHaveAttribute("data-phase", "unknown");
    expect(await h<unknown[]>(page, "records()")).toHaveLength(0);
    await page.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(page.locator("[data-mutation-attempt]")).toContainText("does not prove it was never saved");
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("main")).toContainText("the server confirmed it");
    expect(await h<unknown[]>(page, "records()")).toHaveLength(1);
  });
  it("a stalled body, a malformed 200 and a 5xx after committing are each unknown, never success and never 'nothing happened'", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [flag, setup] of [["hangBody", true], ["corrupt", false], ["err500", false]] as const) {
      const page = await open({}, { width: 1024, height: 900 }, setup);
      await h(page, `mode.${flag} = 1`);
      await title(page).fill(`Case ${flag}`);
      await add(page).click();
      if (setup) { await page.clock.runFor(16_000); }
      await expect(page.locator("[data-mutation-attempt]")).toHaveAttribute("data-phase", "unknown");
      expect(await page.locator("main").innerText()).not.toMatch(BAD);
      await expect(add(page)).toBeDisabled();
      await page.close();
    }
  });
  it("two clicks in the same turn send ONE request", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await title(page).fill("Double press");
    await page.getByRole("button", { name: "Add task" }).dblclick();
    await page.waitForTimeout(150);
    expect(await creates(page)).toHaveLength(1);
    expect(await h<unknown[]>(page, "records()")).toHaveLength(1);
  });
  it("a late answer after the person kept typing never clears the newer text", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.delayMs = 600");
    await title(page).fill("First text");
    await add(page).click();
    await title(page).fill("First text and then some newer words");
    await expect(page.locator("main")).toContainText("What you typed since was kept.");
    await expect(title(page)).toHaveValue("First text and then some newer words");
  });
  it("stopping tracking is a deliberate choice that warns a second copy may exist; after it a new Add is a new request", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.lose = 1");
    await title(page).fill("Pack the cases");
    await add(page).click();
    await expect(page.locator("[data-mutation-attempt]")).toHaveAttribute("data-phase", "unknown");
    await expect(page.locator("main")).toContainText("a second task may be created if the first was saved");
    await page.getByRole("button", { name: "Stop tracking" }).click();
    await expect(page.getByRole("button", { name: "Add task" })).toBeEnabled();
  });
  it("a refusal keeps what was typed and points at the field", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await title(page).fill("x".repeat(200));
    await add(page).click();
    await expect(page.locator("[data-records]")).toContainText("is at most 160 characters");
    await expect(title(page)).toHaveValue("x".repeat(200));
  });
});

describe("F6: private drafts belong to one identity", () => {
  const typeNote = async (page: Page) => { await page.getByLabel("Person *").fill("Ana"); await page.getByLabel("Note").fill("PRIVATE availability note"); };
  it("a manager's draft is NOT shown to a viewer after a refusal; it is never filed under the viewer, and stays kept for the manager only (KF-17)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "availability" });
    await typeNote(page);
    expect(JSON.stringify(await h(page, "storage()"))).toContain("PRIVATE availability note");
    await h(page, "setIdentity('viewer-b','viewer')");
    await expect(page.locator("[data-refused]")).toBeVisible();
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE availability note");
    expect(await page.locator("input, textarea").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).join("|"))).not.toContain("PRIVATE");
    expect((await h<string[]>(page, "keys()")).filter((k) => k.includes("viewer-b"))).toEqual([]); // nothing is ever filed under the viewer
    expect((await h<string[]>(page, "keys()")).filter((k) => k.includes("manager-a")).length).toBeGreaterThan(0); // the manager's own draft is kept for the manager, not thrown away by someone else signing in
    await shot(page, "r1-records-identity-switch-1024x900");
  });
  it("user to user with the same permission: B starts empty and never sees A's draft; A's draft stays kept for A only, and returns when A signs in again (KF-17)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "availability" });
    await typeNote(page);
    await page.reload();
    await expect(page.getByLabel("Note")).toHaveValue("PRIVATE availability note"); // same identity: the legitimate draft survives
    await expect(page.locator("[data-draft-restored]")).toBeVisible();
    await h(page, "setIdentity('manager-c','manager')");
    await expect(page.getByLabel("Note")).toHaveValue("");
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE availability note");
    expect((await h<string[]>(page, "keys()")).filter((k) => k.includes("manager-c"))).toEqual([]); // nothing of A's is filed under B
    await h(page, "setIdentity('manager-a','manager')");
    await expect(page.getByLabel("Note")).toHaveValue("PRIVATE availability note"); // A's work was not thrown away by B signing in
  });
  it("a session that ends by itself shows nothing and discards nothing: the work stays kept for its own account (KF-17)", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "availability" });
    await typeNote(page);
    await h(page, "signOut()");
    await expect(page.locator("[data-records]")).toContainText("Sign in to see coordination records");
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE availability note");
    expect((await h<string[]>(page, "keys()")).filter((k) => k.includes("manager-a")).length).toBeGreaterThan(0);
  });
  it("a legacy event-only draft is purged and never assigned to whoever is signed in", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "availability", legacy: true, userId: "manager-a" });
    await expect(page.getByLabel("Person *")).toHaveValue("");
    expect(JSON.stringify(await h(page, "storage()"))).not.toContain("LEGACY");
    expect(await page.locator("body").innerText()).not.toContain("LEGACY PRIVATE NOTE");
    const v = await open({ kind: "availability", legacy: true, userId: "viewer-b", role: "viewer" });
    await expect(v.locator("[data-refused]")).toBeVisible();
    expect(await v.locator("body").innerText()).not.toContain("LEGACY");
  });
  it("a delayed read that began under the previous identity shows nothing for the new one", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "task", seed: [{ id: "t1", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "A-only visible task" } }] });
    await page.getByLabel("Task *").waitFor();
    await h(page, "mode.readDelayMs = 400");
    await h(page, "setIdentity('manager-c','manager')");
    await h(page, "mode.readDelayMs = 0");
    await h(page, "setIdentity('viewer-b','viewer')");
    await page.waitForTimeout(700);
    expect(await h<number>(page, "outstandingReads()")).toBe(0);
    await expect(page.locator("[data-records]")).not.toContainText("Checking");
  });
});

describe("layout: Records at phone, small laptop, 1200x750, enlarged text and long unbroken content", () => {
  for (const [w, hgt] of [[390, 844], [1024, 600], [1200, 750]] as const) {
    it(`no horizontal scroll at ${w}x${hgt} with 200% text and a long unbroken record title`, async (ctx) => {
      if (SKIP(ctx)) return;
      const long = "L".repeat(160);
      const page = await open({ kind: "task", seed: [{ id: "t1", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: long } }] }, { width: w, height: hgt });
      await page.getByLabel("Task *").waitFor();
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await title(page).fill(long);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const offenders = over > 1 ? await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 6).map((e) => `${e.tagName}.${(e as HTMLElement).className.toString().slice(0, 60)} right=${Math.round(e.getBoundingClientRect().right)}`)) : [];
      expect(over, offenders.join(" | ")).toBeLessThanOrEqual(1);
      await shot(page, `r1-records-${w}x${hgt}-200pct-long`);
    });
  }
});
