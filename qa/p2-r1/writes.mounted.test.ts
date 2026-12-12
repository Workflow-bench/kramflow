// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 30_000 });
// R1 F5 on the OTHER new write surfaces, mounted: connections, copy, restore and the script editor, with the real components and the real mutation lifecycle behind a transport that
// commits then loses an answer or never delivers one. Not a database, RLS or realtime proof.
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-writes.tsx"), path.join(__dirname, "writes-fixture.ts"));
  browser = prepared.browser;
  skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function open(cfg: Record<string, unknown>, size = { width: 1024, height: 800 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[r1 writes pageerror]", (e.stack ?? String(e)).slice(0, 500)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return page;
}
const h = <T = unknown>(page: Page, expr: string) => page.evaluate(`window.__h.${expr}`) as Promise<T>;
const BAD = /Not sent|not saved|Nothing was (changed|copied)|It was not/i;

// Settings 06: the "connections panel" tests that lived here exercised the PREVIOUS panel (its own state, its bare ok:true confirmation, its permanent form). Connections is now a workspace held by the Settings page with
// strict acknowledgements, so those two checks moved, strengthened, into qa/nav/connections.mounted.test.ts (no installed destination; a lost create answer is unknown, never saved or not saved, and the replay uses the same id).

describe("copy dialog", () => {
  it("a lost answer after the copy was made is unknown, never 'nothing was copied'; nothing is sent again; the check reads the target show", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "copy" });
    await page.getByRole("button", { name: "See what will be copied" }).click();
    await h(page, "mode.lose = 1");
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown");
    expect(await page.locator("body").innerText()).not.toMatch(BAD);
    expect((await h<{ copies: number }>(page, "state()")).copies).toBe(1);
    await page.locator("[data-dialog-attempts]").getByRole("button", { name: "Check what the server shows" }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toContainText("lists 2 cues right now");
    expect((await h<{ method: string; body: { confirm?: boolean } }[]>(page, "log()")).filter((c) => c.body?.confirm)).toHaveLength(1);
  });
});

describe("restore dialog", () => {
  it("a lost answer after the restore is unknown, and the check says the entry left the deleted list without claiming which request did it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "restore" });
    await page.locator("[data-deleted-cues]").waitFor();
    
    await page.locator("[data-deleted-cues]").getByText("Deleted opener").waitFor({ timeout: 5000 });
    await h(page, "mode.lose = 1");
    await page.getByRole("button", { name: "Restore", exact: true }).click({ timeout: 5000 });
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown", { timeout: 5000 });
    expect(await page.locator("body").innerText()).not.toMatch(BAD);
    expect((await h<{ restored: number }>(page, "state()")).restored).toBe(1);
    await page.locator("[data-dialog-attempts]").getByRole("button", { name: "Check what the server shows" }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toContainText("no longer in the deleted list");
  });
});

describe("script editor", () => {
  it("a lost answer is unknown; an exact replay creates NO second block; Add stays blocked meanwhile", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "script" });
    await page.getByLabel("Text").fill("Welcome everyone");
    await h(page, "mode.lose = 1");
    await page.getByRole("button", { name: "Add block" }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown");
    expect(await page.locator("[data-script-editor]").innerText()).not.toMatch(BAD);
    await expect(page.getByRole("button", { name: "Add block" })).toBeDisabled();
    expect((await h<{ blocks: number }>(page, "state()")).blocks).toBe(1);
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-script-editor]")).toContainText("the server confirmed it");
    expect((await h<{ blocks: number }>(page, "state()")).blocks).toBe(1);
    const posts = (await h<{ method: string; body: { id: string } }[]>(page, "log()")).filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0].body.id).toBe(posts[1].body.id);
  });
});

describe("R2-F1 on the script editor", () => {
  it("lost answer, resend refused 403: the original stays unknown, Add stays blocked, one block exists; the exact replay later still leaves one", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "script" });
    await page.getByLabel("Text").fill("Welcome everyone");
    await h(page, "mode.lose = 1");
    await page.getByRole("button", { name: "Add block" }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown");
    await h(page, "mode.deny = 1");
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-retry-note]")).toContainText("says nothing about whether the first request was applied");
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown");
    await expect(page.getByRole("button", { name: "Add block" })).toBeDisabled();
    expect((await h<{ blocks: number }>(page, "state()")).blocks).toBe(1);
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-script-editor]")).toContainText("the server confirmed it");
    expect((await h<{ blocks: number }>(page, "state()")).blocks).toBe(1);
  });
});
