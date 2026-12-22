// @vitest-environment node
import path from "node:path";
import { type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 90_000 });
// KF-03 (Lab Claude audit, confirmed at 848bf14): a full load of Coordinate deleted every unsent draft and every queued or unknown-outcome note, for every event.
// Cause: the page purged private drafts while the browser still did not know who was signed in, and a purge for "nobody" removes everyone's work.
// The REAL RecordsView, queue and identity primitives run over a disposable transport (a model, not a database). `lateIdentity` makes the page mount the way a real
// load does: the identity is UNKNOWN until the auth check answers. The real-database run is in e2e/ (see KF-03 handoff).
let prepared: Prepared; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts")); skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const seed = [{ id: "t0", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "Anchor" } }];
const LATE = 350; // ms the identity stays unknown after the page mounts
const url = (cfg: Record<string, unknown>) => `file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`;
async function ready(page: Page) { await page.locator("[data-records]").waitFor(); await page.getByLabel("Comment *").waitFor(); }
async function open(ctx: BrowserContext, cfg: Record<string, unknown> = {}): Promise<Page> {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.warn("[kf03 pageerror]", (e.stack ?? String(e)).slice(0, 300)));
  await page.goto(url({ kind: "comment", seed, lateIdentity: LATE, ...cfg }));
  await ready(page);
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const fill = async (p: Page, text: string) => { await p.getByLabel("About").selectOption("record"); await p.getByLabel("Target *").fill("t0"); await p.getByLabel("Comment *").fill(text); };
const add = (p: Page) => p.getByRole("button", { name: "Add comment" }).click();
const entries = (p: Page) => p.locator("[data-queue-entry]");
const posts = async (p: Page) => (await h<{ method: string; body: { id?: string; data?: { body?: string } } | null; status: number }[]>(p, "log()")).filter((c) => c.method === "POST");
const keys = (p: Page) => h<string[]>(p, "keys()");
const newContext = () => prepared.browser!.newContext({ viewport: { width: 1100, height: 1000 } });

const D = "KF03 UNSENT DRAFT";
const Q = "KF03 QUEUED OFFLINE NOTE";
const U = "KF03 UNKNOWN OUTCOME NOTE";

/** Builds the three kinds of pending work in one page: an unknown-outcome note, a queued (offline) note, and an unsent draft. */
/**
 * Builds the three kinds of pending work in one page, and leaves the browser OFFLINE (going online would send the queued note, as it should):
 * U was written offline, then sent when the connection returned while its answer was lost, so the server HAS it and the page does not know (unknown outcome);
 * Q was written offline and never sent (queued); D is typed and not submitted (draft).
 */
async function pending(page: Page, ctx: BrowserContext) {
  await ctx.setOffline(true);
  await fill(page, U); await add(page);
  await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "queued");
  await h(page, "mode.lose = 1");
  await ctx.setOffline(false); // "online": the queue sends U, the server commits it, the answer is lost
  await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "unknown");
  await ctx.setOffline(true);
  await fill(page, Q); await add(page);
  await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
  await fill(page, D);
  await expect.poll(async () => (await keys(page)).some((k) => k.endsWith(":comment"))).toBe(true);
}

describe("KF-03: a full load of Coordinate keeps this account's work", () => {
  it("reload keeps the unsent draft, the queued note and the unknown-outcome note, each in its own state, and sends nothing", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await pending(page, ctx);
      await page.reload(); await ready(page);
      await page.waitForTimeout(LATE + 600); // past the moment the identity becomes known, and past the old purge
      await expect(entries(page)).toHaveCount(2);
      await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "unknown");
      await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
      await expect(page.getByLabel("Comment *")).toHaveValue(D);
      expect((await keys(page)).filter((k) => k.startsWith("kramflow-draft:records:")).length).toBeGreaterThanOrEqual(2);
      expect(await posts(page)).toHaveLength(0); // a reload alone never sends a queued note and never resends an unknown one
    } finally { await ctx.close(); }
  });

  it("another event's drafts for the same account are untouched by opening this one", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      const other = "kramflow-draft:records:manager-a:other-event:comment";
      await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ v: 1, userId: "manager-a", eventId: "other-event", kind: "comment", savedAt: Date.now(), data: { body: "OTHER EVENT DRAFT" } })), other);
      await page.reload(); await ready(page);
      await page.waitForTimeout(LATE + 600);
      expect(await page.evaluate((k) => localStorage.getItem(k), other)).toContain("OTHER EVENT DRAFT");
    } finally { await ctx.close(); }
  });

  it("offline, reload, back online: the queued note is sent exactly once, and the unknown one is not resent", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await pending(page, ctx);
      await page.reload(); await ready(page);
      await page.waitForTimeout(LATE + 600);
      await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
      await ctx.setOffline(false); // the browser reports "online" again
      await expect(entries(page).filter({ hasText: Q })).toHaveCount(0, { timeout: 10_000 });
      const sent = await posts(page);
      expect(sent.filter((p) => p.body?.data?.body === Q)).toHaveLength(1);
      expect(sent.filter((p) => p.body?.data?.body === U)).toHaveLength(0);
      await expect(entries(page).filter({ hasText: U })).toHaveAttribute("data-state", "unknown");
    } finally { await ctx.close(); }
  });

  it("a new tab keeps what the first tab holds, and a second tab does not erase it", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await pending(one, ctx);
      const two = await open(ctx);
      await two.waitForTimeout(LATE + 600);
      await expect(entries(two)).toHaveCount(2);
      await expect(entries(one)).toHaveCount(2);
      expect((await keys(one)).some((k) => k.endsWith(":queue"))).toBe(true);
    } finally { await ctx.close(); }
  });

  it("another tab discards this account's work while signing out: this tab drops what it holds and never writes it back (KF-17)", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await pending(one, ctx);
      await expect(entries(one)).toHaveCount(2);
      const two = await open(ctx);
      await expect(entries(two)).toHaveCount(2, { timeout: 30_000 });
      // What the sign-out in tab two does when the person discards: raise the account's discard generation first, then remove the account's keys.
      await two.evaluate(() => {
        localStorage.setItem("kramflow-discard-gen:manager-a", "1");
        for (const k of Object.keys(localStorage)) if (k.startsWith("kramflow-draft:records:manager-a:")) localStorage.removeItem(k);
      });
      await expect(entries(one)).toHaveCount(0, { timeout: 30_000 });
      await one.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await one.waitForTimeout(1500);
      const work = (ks: string[]) => ks.filter((k) => k.startsWith("kramflow-draft:records:") && k.includes("manager-a"));
      expect(work(await keys(one))).toEqual([]); // nothing was written back
      expect(work(await keys(two))).toEqual([]);
      expect((await posts(one)).filter((x) => x.body?.data?.body === Q)).toHaveLength(0); // and nothing was sent
    } finally { await ctx.close(); }
  });

  it("when nobody is signed in, or a different account signs in, the first account's work is never shown and is kept for that account only (KF-17)", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await pending(page, ctx);
      await h(page, "setIdentity('viewer-b','viewer')");
      await page.locator("[data-records]").waitFor();
      await page.waitForTimeout(500);
      expect((await keys(page)).filter((k) => k.includes("manager-a")).length).toBeGreaterThan(0); // not thrown away because someone else signed in
      expect((await keys(page)).filter((k) => k.includes("viewer-b"))).toEqual([]); // and never filed under the other account
      await expect(entries(page)).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(Q);
      await h(page, "signOut()");
      await page.waitForTimeout(500);
      expect((await keys(page)).filter((k) => k.includes("manager-a")).length).toBeGreaterThan(0); // a session that ended by itself is not the person's decision to discard
      await expect(page.locator("body")).not.toContainText(Q);
      await h(page, "setIdentity('manager-a','manager')");
      await expect(entries(page)).toHaveCount(2, { timeout: 30_000 }); // both queued entries, and they are there for the account when it signs in again
    } finally { await ctx.close(); }
  });
});
