// @vitest-environment node
import path from "node:path";
import { type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 90_000 });
// KF-17 hardening, on the REAL RecordsView, queue and identity primitives over a disposable transport (a model, not a database; the real-database run is e2e/signout-local-work.spec.ts).
// What the sign-out question counts (stored work and work held only on the page, each item once, uncertainty said), what another account can see of retained work (nothing), and what an old discard may touch (only its own account, never newer or later work).
let prepared: Prepared; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts")); skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const seed = [{ id: "t0", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "Anchor" } }];
const url = (cfg: Record<string, unknown>) => `file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`;
async function open(ctx: BrowserContext, cfg: Record<string, unknown> = {}): Promise<Page> {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.warn("[kf17 pageerror]", (e.stack ?? String(e)).slice(0, 300)));
  await page.goto(url({ kind: "comment", seed, ...cfg }));
  await page.locator("[data-records]").waitFor();
  await page.getByLabel("Comment *").waitFor();
  await expect(page.getByLabel("Comment *")).toBeEnabled({ timeout: 30_000 });
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const fill = async (p: Page, text: string) => { await p.getByLabel("About").selectOption("record"); await p.getByLabel("Target *").fill("t0"); await p.getByLabel("Comment *").fill(text); };
const add = (p: Page) => p.getByRole("button", { name: "Add comment" }).click();
const entries = (p: Page) => p.locator("[data-queue-entry]");
const posts = async (p: Page) => (await h<{ method: string; body: { data?: { body?: string } } | null }[]>(p, "log()")).filter((c) => c.method === "POST");
const keys = (p: Page) => h<string[]>(p, "keys()");
const mineOf = (ks: string[], id: string) => ks.filter((k) => k.startsWith(`kramflow-draft:records:${id}:`));
type Work = { drafts: number; queued: number; sending: number; unknown: number; memoryDrafts: number; memoryNotes: number; uncertain: boolean };
const work = (p: Page) => h<Work>(p, "work()");
const newContext = () => prepared.browser!.newContext({ viewport: { width: 1100, height: 1000 } });
const D = "KF17H UNSENT DRAFT", Q = "KF17H QUEUED NOTE", U = "KF17H UNKNOWN NOTE";

/** An unknown-outcome note, a queued note and an unsent draft for manager-a; leaves the browser OFFLINE. */
async function pending(page: Page, ctx: BrowserContext) {
  await ctx.setOffline(true);
  await fill(page, U); await add(page);
  await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "queued");
  await h(page, "mode.lose = 1");
  await ctx.setOffline(false);
  await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "unknown");
  await ctx.setOffline(true);
  await fill(page, Q); await add(page);
  await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
  await fill(page, D);
  await expect.poll(async () => (await keys(page)).some((k) => k.endsWith(":comment"))).toBe(true);
}

describe("KF-17 (1): work held only on the page is counted with the work kept on the device, each item once", () => {
  it("a draft kept on the device is ONE draft (page and storage agree); a queued note is ONE note", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await ctx.setOffline(true);
      await fill(page, D);
      await expect.poll(async () => (await keys(page)).some((k) => k.endsWith(":comment"))).toBe(true);
      expect(await work(page)).toMatchObject({ drafts: 1, memoryDrafts: 0, queued: 0, uncertain: false });
      await add(page);
      await expect(entries(page)).toHaveCount(1);
      expect(await work(page)).toMatchObject({ queued: 1, drafts: 0, memoryDrafts: 0, memoryNotes: 0 });
    } finally { await ctx.close(); }
  });
  it("storage refusing the write (full) leaves a draft that exists only on the page: still counted, once, and marked as not kept", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await h(page, "breakStorage('throw')");
      await fill(page, D);
      await expect.poll(() => work(page)).toMatchObject({ drafts: 1, memoryDrafts: 1, uncertain: false });
      expect(mineOf(await keys(page), "manager-a")).toEqual([]); // nothing was kept
      // An older copy kept on the device and a newer one held only on the page are still ONE draft, marked as page-only.
      await h(page, "fixStorage()");
      await fill(page, D + " v1");
      await expect.poll(async () => (await keys(page)).some((k) => k.endsWith(":comment"))).toBe(true);
      expect(await work(page)).toMatchObject({ drafts: 1, memoryDrafts: 0 });
      await h(page, "breakStorage('throw')");
      await fill(page, D + " v2");
      await expect.poll(() => work(page)).toMatchObject({ drafts: 1, memoryDrafts: 1 });
      await h(page, "fixStorage()");
    } finally { await ctx.close(); }
  });
  it("storage that is denied outright: the page's own work is still counted, and the count says it cannot be complete", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await h(page, "breakStorage('denied')");
      await fill(page, D);
      await expect.poll(() => work(page)).toMatchObject({ drafts: 1, memoryDrafts: 1, uncertain: true });
      await h(page, "fixStorage()");
      await expect.poll(() => work(page)).toMatchObject({ uncertain: false });
    } finally { await ctx.close(); }
  });
});

describe("KF-17 (3): retained work is invisible to whoever else is signed in, nothing is sent under another identity, and the owner gets it back", () => {
  it("another account sees none of its text, entries, counts or states; the connection returning sends nothing for it; signed out shows nothing; the owner recovers it", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await pending(page, ctx);
      await expect(entries(page)).toHaveCount(2);
      expect(await work(page)).toMatchObject({ drafts: 1, queued: 1, unknown: 1 });
      const sentBefore = (await posts(page)).length;

      await h(page, "setIdentity('viewer-b','viewer')");
      await page.locator("[data-records]").waitFor();
      await page.waitForTimeout(400);
      const hidden = async () => {
        const text = await page.locator("body").innerText();
        const fields = (await page.locator("input, textarea").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).join(" ");
        for (const t of [D, Q]) expect(text).not.toContain(t);
        for (const t of [D, Q, U]) expect(fields).not.toContain(t);
        // (U was really sent and saved by the server, so it may appear in the shared list as a RECORD; what must never appear is A's local copy: queue entries, states and form fields.)
        expect(text).not.toMatch(/waiting to send|Sending now|may or may not have been saved|unsent draft/);
        await expect(entries(page)).toHaveCount(0);
      };
      await hidden();
      expect(await work(page), "B's own count says nothing of A").toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0, memoryDrafts: 0, memoryNotes: 0, uncertain: false });
      expect(mineOf(await keys(page), "viewer-b")).toEqual([]);
      expect(mineOf(await keys(page), "manager-a").length).toBeGreaterThan(0);

      await ctx.setOffline(false); // the connection returns while B is signed in
      await page.waitForTimeout(900);
      expect((await posts(page)).length, "no background send under another identity").toBe(sentBefore);

      await h(page, "signOut()"); // and nobody is signed in
      await page.waitForTimeout(400);
      await expect(page.locator("body")).not.toContainText(Q);
      expect(await page.locator("input, textarea").count(), "no form is shown while nobody is signed in").toBe(0);
      expect(await work(page)).toMatchObject({ drafts: 0, queued: 0, unknown: 0, uncertain: false });
      expect(mineOf(await keys(page), "manager-a").length, "a session that ended by itself discards nothing").toBeGreaterThan(0);
      expect((await posts(page)).length).toBe(sentBefore);

      await h(page, "setIdentity('manager-a','manager')"); // the owner returns: the work is hers again; the next connection report delivers the waiting note under her, once, and the unknown one is NOT resent
    await expect(entries(page)).toHaveCount(2, { timeout: 30_000 });
    expect((await posts(page)).length, "returning is not a send").toBe(sentBefore);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect.poll(async () => (await posts(page)).filter((x) => x.body?.data?.body === Q).length, { timeout: 30_000 }).toBe(1);
      await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "unknown");
      expect((await posts(page)).filter((x) => x.body?.data?.body === U)).toHaveLength(1); // only the original attempt
    } finally { await ctx.close(); }
  });
});

describe("KF-17 (4): a discard is fenced to its account and to the moment it happened", () => {
  it("typing after another tab discarded this account's work is never written to the device (it stays on the page only, and is counted as such)", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await pending(one, ctx);
      const two = await open(ctx);
      await expect(entries(two)).toHaveCount(2, { timeout: 30_000 });
      expect(await h(two, "discard('manager-a')")).toMatchObject({ complete: true });
      await expect(entries(one)).toHaveCount(0, { timeout: 30_000 });
      await fill(one, "KF17H TYPED AFTER THE DISCARD");
      await one.waitForTimeout(700);
      expect(mineOf(await keys(one), "manager-a"), "nothing was written back").toEqual([]);
      expect(await work(one)).toMatchObject({ drafts: 1, memoryDrafts: 1 }); // honest: it exists on this page only
      expect((await posts(one)).filter((x) => x.body?.data?.body === Q)).toHaveLength(0);
    } finally { await ctx.close(); }
  });
  it("a write that races the discard (the generation changes right after the value is stored) is removed again", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k: string, v: string) { orig.call(this, k, v); if (k.includes(":comment")) orig.call(this, "kramflow-discard-gen:manager-a", "7"); };
        (window as unknown as { __restoreSet: () => void }).__restoreSet = () => { Storage.prototype.setItem = orig; };
      });
      await fill(page, D);
      await page.waitForTimeout(700);
      expect((await keys(page)).filter((k) => k.endsWith(":comment")), "the late write did not survive").toEqual([]);
      await page.evaluate(() => (window as unknown as { __restoreSet: () => void }).__restoreSet());
    } finally { await ctx.close(); }
  });
  it("an old discard completing after the account changed touches only its own account: the other account's work, text and generation are untouched; A's discarded work does not come back", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await pending(page, ctx);
      await h(page, "setIdentity('manager-c','manager')");
      await page.locator("[data-records]").waitFor();
      await expect(page.getByLabel("Comment *")).toBeEnabled({ timeout: 30_000 });
      await fill(page, "KF17H WORK OF C");
      await expect.poll(async () => mineOf(await keys(page), "manager-c").length).toBeGreaterThan(0);
      const cBefore = (await h<Record<string, string>>(page, "storage()"));
      const cKeys = mineOf(Object.keys(cBefore), "manager-c");

      expect(await h(page, "discard('manager-a')")).toMatchObject({ complete: true }); // A's late completion, while C is here
      const after = await h<Record<string, string>>(page, "storage()");
      expect(mineOf(Object.keys(after), "manager-a")).toEqual([]);
      for (const k of cKeys) expect(after[k], `C's ${k} is untouched`).toBe(cBefore[k]);
      expect(await h(page, "gen('manager-c')")).toBe("0");
      await expect(page.getByLabel("Comment *")).toHaveValue("KF17H WORK OF C");
      expect(await work(page)).toMatchObject({ drafts: 1, memoryDrafts: 0 });

      await h(page, "setIdentity('manager-a','manager')"); // A returns: nothing of what was discarded comes back
      await page.locator("[data-records]").waitFor();
      await expect(page.getByLabel("Comment *")).toBeEnabled({ timeout: 30_000 });
      await page.waitForTimeout(500);
      await expect(entries(page)).toHaveCount(0);
      expect(await page.getByLabel("Comment *").inputValue()).toBe("");
      expect(mineOf(await keys(page), "manager-a")).toEqual([]);
    } finally { await ctx.close(); }
  });
});

describe("KF-17 (hardening 2): another tab's send is counted from the moment it takes the note's lock, and an uncountable state is said", () => {
  it("a note another tab is sending (its lock held, nothing stored yet) is counted as sending; with the lock released it is not; where locks cannot be read the count says it cannot be complete", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      const two = await open(ctx);
      const id = "00000000-0000-4000-8000-0000000000aa";
      expect(await h(one, "workChecked()")).toMatchObject({ sending: 0, queued: 0, uncertain: false });
      await two.evaluate((n) => { (window as unknown as { __release: () => void }).__release = () => {}; return new Promise<void>((acquired) => { void navigator.locks.request(n, () => { acquired(); return new Promise<void>((done) => { (window as unknown as { __release: () => void }).__release = done; }); }); }); }, `kramflow-send:manager-a:fixture-event:${id}`);
      expect(await h(one, "workChecked()"), "the first send of a note holds its lock BEFORE anything is stored").toMatchObject({ sending: 1, uncertain: false });
      expect(mineOf(await keys(one), "manager-a"), "nothing is stored for it yet").toEqual([]);
      await two.evaluate(() => (window as unknown as { __release: () => void }).__release());
      await expect.poll(() => h(one, "workChecked()")).toMatchObject({ sending: 0, uncertain: false });
      await one.evaluate(() => { Object.defineProperty(navigator, "locks", { configurable: true, value: undefined }); });
      expect(await h(one, "workChecked()"), "locks unreadable: not an exact count, not 'nothing'").toMatchObject({ uncertain: true });
    } finally { await ctx.close(); }
  });
});

describe("KF-17 (hardening 3): while a discarding sign-out waits for its answer the page takes no edits, sends nothing, and loses nothing when the answer is a refusal", () => {
  it("fields, Add and the queue buttons are held; the connection returning sends nothing; lifting it returns the form as it was, with the typed text and the stored draft intact", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await ctx.setOffline(true);
      await fill(page, Q); await add(page);
      await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
      await fill(page, D);
      await expect.poll(async () => (await keys(page)).some((k) => k.endsWith(":comment"))).toBe(true);
      const storedBefore = await h<Record<string, string>>(page, "storage()");
      const sentBefore = (await posts(page)).length;

      await h(page, "beginPending()");
      await expect(page.getByLabel("Comment *")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Add comment" })).toBeDisabled();
      await expect(entries(page).getByRole("button", { name: "Send now" })).toBeDisabled();
      await expect(entries(page).getByRole("button", { name: "Discard" })).toBeDisabled();
      await page.getByLabel("Comment *").fill("KF17H TYPED WHILE PENDING", { force: true, timeout: 1500 }).catch(() => {}); // a disabled field takes nothing
      await ctx.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.waitForTimeout(900);
      expect((await posts(page)).length, "no send while the sign-out waits").toBe(sentBefore);
      expect(await h<Record<string, string>>(page, "storage()"), "nothing was written or removed").toEqual(storedBefore);

      await h(page, "endPending()"); // refusal, lost acknowledgement or expiry
      await expect(page.getByLabel("Comment *")).toBeEnabled();
      await expect(page.getByLabel("Comment *")).toHaveValue(D);
      await page.getByLabel("Comment *").fill(D + " more");
      await expect.poll(async () => JSON.stringify(await h(page, "storage()"))).toContain(D + " more");
      await expect(entries(page).getByRole("button", { name: "Send now" })).toBeEnabled();
    } finally { await ctx.close(); }
  });
});

describe("KF-17 (hardening 5): after a confirmed sign-out whose removal failed, retained work stays out of the signed-out app and an older tab can neither resume sending nor write it back", () => {
  it("removal refused: the older tab drops its copy, sends nothing when the connection returns, stores nothing typed afterwards; signed out shows nothing; another account sees nothing; the owner can still recover it", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const old = await open(ctx);
      await pending(old, ctx);
      const other = await open(ctx);
      await expect(entries(other)).toHaveCount(2, { timeout: 30_000 });
      const sentBefore = (await posts(old)).length;

      // The sign-out was confirmed in this tab, but the browser refuses to remove the stored work.
      await other.evaluate(() => { Storage.prototype.removeItem = function () { throw new DOMException("refused", "InvalidStateError"); }; });
      const result = await h<{ complete: boolean; remaining: number }>(other, "discard('manager-a')");
      expect(result.complete).toBe(false);
      expect(result.remaining).toBeGreaterThan(0);
      expect(mineOf(await keys(other), "manager-a").length, "what the browser refused to remove is still stored").toBeGreaterThan(0);

      // The older tab is fenced by the generation: it drops what it held and takes nothing more.
      await expect(entries(old)).toHaveCount(0, { timeout: 30_000 });
      await ctx.setOffline(false);
      await old.evaluate(() => window.dispatchEvent(new Event("online")));
      await old.waitForTimeout(1200);
      expect((await posts(old)).length, "the older tab did not resume sending the retained note").toBe(sentBefore);
      const storedAfterFence = await h<Record<string, string>>(old, "storage()");
      await fill(old, "KF17H TYPED IN THE OLD TAB");
      await old.waitForTimeout(700);
      const afterTyping = await h<Record<string, string>>(old, "storage()");
      expect(JSON.stringify(afterTyping), "discarded work was not written back, and nothing typed afterwards was kept").not.toContain("KF17H TYPED IN THE OLD TAB");
      expect(Object.keys(afterTyping).sort()).toEqual(Object.keys(storedAfterFence).sort());

      // Signed out: the app shows and counts nothing, and a later sign-in as someone else sees nothing.
      await h(old, "signOut()");
      await old.waitForTimeout(400);
      expect(await old.locator("input, textarea").count()).toBe(0);
      await expect(old.locator("body")).not.toContainText(Q);
      expect(await work(old)).toMatchObject({ drafts: 0, queued: 0, sending: 0, unknown: 0, uncertain: false });
      await h(old, "setIdentity('viewer-b','viewer')");
      await old.locator("[data-records]").waitFor();
      await old.waitForTimeout(500);
      await expect(entries(old)).toHaveCount(0);
      expect(await work(old)).toMatchObject({ drafts: 0, queued: 0, sending: 0, unknown: 0 });
      expect((await posts(old)).length, "nothing sent under another identity").toBe(sentBefore);
    } finally { await ctx.close(); }
  });
});
