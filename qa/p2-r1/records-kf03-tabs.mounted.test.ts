// @vitest-environment node
import path from "node:path";
import { type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 120_000 });
// KF-03, several tabs of one browser. The REAL RecordsView, queue and Web Locks run in each tab; only the server is a disposable per-tab model. Because every tab has its OWN model server,
// the sends are counted across tabs (a note id sent from two tabs is two dispatches), which is the thing that must not happen. Whether the real server writes a note once is a
// different question, answered by the real-database run (e2e/coordinate-queue.spec.ts), not here.
let prepared: Prepared; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts")); skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const seed = [{ id: "t0", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "Anchor" } }];
const LATE = 250;
const url = (cfg: Record<string, unknown>) => `file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`;
async function open(ctx: BrowserContext, cfg: Record<string, unknown> = {}): Promise<Page> {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.warn("[kf03-tabs pageerror]", (e.stack ?? String(e)).slice(0, 300)));
  await page.goto(url({ kind: "comment", seed, lateIdentity: LATE, ...cfg }));
  await page.locator("[data-records]").waitFor();
  await page.getByLabel("Comment *").waitFor();
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const fill = async (p: Page, text: string) => { await p.getByLabel("About").selectOption("record"); await p.getByLabel("Target *").fill("t0"); await p.getByLabel("Comment *").fill(text); };
const add = (p: Page) => p.getByRole("button", { name: "Add comment" }).click();
const entries = (p: Page) => p.locator("[data-queue-entry]");
const entry = (p: Page, text: string) => entries(p).filter({ hasText: text });
const queueOffline = async (p: Page, text: string) => { await fill(p, text); await add(p); await expect(entry(p, text)).toHaveAttribute("data-state", "queued"); };
type Sent = { method: string; body: { id?: string; data?: { body?: string } } | null; status: number };
const posts = async (p: Page) => (await h<Sent[]>(p, "log()")).filter((c) => c.method === "POST");
const dispatchesOf = async (pages: Page[], text: string) => (await Promise.all(pages.map(posts))).flat().filter((c) => c.body?.data?.body === text);
const doc = async (p: Page) => { const s = await h<Record<string, string>>(p, "storage()"); const k = Object.keys(s).find((x) => x.endsWith(":fixture-event:queue")); return k ? (JSON.parse(s[k]).data as { entries: { id: string; state: string; data: { body?: string } | null }[]; gone: Record<string, number> }) : { entries: [], gone: {} }; };
const texts = async (p: Page) => (await doc(p)).entries.map((e) => e.data?.body).sort();
const newContext = () => prepared.browser!.newContext({ viewport: { width: 1100, height: 900 } });
const settle = (p: Page) => p.waitForTimeout(500);
/** Stops this tab hearing about storage changes from other tabs, so it holds a STALE copy until it next reads storage itself (a tab in the background, or one that has not caught up yet). */
const freezeStorageEvents = (ctx: BrowserContext) => ctx.addInitScript(() => { window.addEventListener("storage", (e) => { if ((window as unknown as { __freeze?: boolean }).__freeze) e.stopImmediatePropagation(); }, true); });

describe("KF-03 tabs: one dispatch of a queued note, however many tabs are open", () => {
  it("two tabs come online at the same moment: the queued note is dispatched once, and both tabs end with it gone", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(one, "SIMULTANEOUS");
      const two = await open(ctx);
      await expect(entry(two, "SIMULTANEOUS")).toHaveAttribute("data-state", "queued");
      await ctx.setOffline(false); // both tabs get "online" together
      await expect(entries(one)).toHaveCount(0, { timeout: 15_000 });
      await expect(entries(two)).toHaveCount(0, { timeout: 15_000 });
      expect(await dispatchesOf([one, two], "SIMULTANEOUS")).toHaveLength(1);
    } finally { await ctx.close(); }
  });

  it("five notes and three tabs at once: every note is dispatched exactly once in total", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      for (const t of ["N1", "N2", "N3", "N4", "N5"]) await queueOffline(one, t);
      const two = await open(ctx); const three = await open(ctx);
      await expect(entries(three)).toHaveCount(5);
      await ctx.setOffline(false);
      for (const p of [one, two, three]) await expect(entries(p)).toHaveCount(0, { timeout: 20_000 });
      for (const t of ["N1", "N2", "N3", "N4", "N5"]) expect(await dispatchesOf([one, two, three], t), t).toHaveLength(1);
    } finally { await ctx.close(); }
  });

  it("the tab that was sending closes before its answer: the other tab shows the note as UNKNOWN, never sends it, and a deliberate resend sends it once", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(one, "CLOSED MID SEND");
      const two = await open(ctx);
      await expect(entry(two, "CLOSED MID SEND")).toHaveAttribute("data-state", "queued");
      await h(one, "mode.never = 1"); await h(two, "mode.never = 1"); // whichever tab sends, its request leaves and is never answered
      await ctx.setOffline(false);
      await expect.poll(async () => (await posts(one)).length + (await posts(two)).length).toBe(1);
      const sender = (await posts(one)).length === 1 ? one : two;
      const other = sender === one ? two : one;
      await expect(entry(other, "CLOSED MID SEND")).toHaveAttribute("data-state", "sending"); // a tab that is alive and sending is not "unknown"
      await sender.close();
      await expect(entry(other, "CLOSED MID SEND")).toHaveAttribute("data-state", "unknown", { timeout: 10_000 });
      await ctx.setOffline(true); await ctx.setOffline(false); // "online" again: an unknown note is never sent on its own
      await settle(other);
      expect(await posts(other)).toHaveLength(0);
      await expect(entry(other, "CLOSED MID SEND")).toHaveAttribute("data-state", "unknown");
      await h(other, "mode.never = 0"); // this tab never sent anything, so its "never answer" setting is still armed
      await entry(other, "CLOSED MID SEND").getByRole("button", { name: "Send the same request again" }).click(); // the person chooses
      await expect(entries(other)).toHaveCount(0, { timeout: 10_000 });
      const sent = await posts(other);
      expect(sent).toHaveLength(1);
      expect(sent[0].body?.id).toBeTruthy();
    } finally { await ctx.close(); }
  });

  it("a reload while a note is sending shows it as unknown, and a reload does not send it", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(page, "RELOADED MID SEND");
      await h(page, "mode.never = 1");
      await ctx.setOffline(false);
      await expect(entry(page, "RELOADED MID SEND")).toHaveAttribute("data-state", "sending");
      await page.reload();
      await page.locator("[data-records]").waitFor();
      await expect(entry(page, "RELOADED MID SEND")).toHaveAttribute("data-state", "unknown", { timeout: 10_000 });
      expect(await posts(page)).toHaveLength(0);
    } finally { await ctx.close(); }
  });

  it("without Web Locks nothing is sent on its own, the notes are kept, and Send now still sends one deliberately", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      await ctx.addInitScript(() => { Object.defineProperty(navigator, "locks", { value: undefined, configurable: true }); });
      const page = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(page, "NO LOCKS A"); await queueOffline(page, "NO LOCKS B");
      await ctx.setOffline(false);
      await settle(page);
      expect(await posts(page)).toHaveLength(0);
      await expect(entries(page)).toHaveCount(2);
      await expect(page.getByText(/can't tell whether another tab is already sending/)).toBeVisible();
      await page.reload(); await page.locator("[data-records]").waitFor();
      await expect(entries(page)).toHaveCount(2); // still there after a reload
      await entry(page, "NO LOCKS A").getByRole("button", { name: "Send now" }).click();
      await expect(entry(page, "NO LOCKS A")).toHaveCount(0);
      expect(await dispatchesOf([page], "NO LOCKS A")).toHaveLength(1);
      expect(await dispatchesOf([page], "NO LOCKS B")).toHaveLength(0);
    } finally { await ctx.close(); }
  });
});

describe("KF-03 tabs: no Web Locks, storage that fails, and unknown outcomes", () => {
  it("without Web Locks, two tabs pressing Send now on the same note at the same moment: the note ends sent, nothing is stuck, and the number of dispatches is recorded", async (c) => {
    if (SKIP(c)) return;
    const tally: Record<number, number> = {};
    for (let trial = 1; trial <= 6; trial++) {
      const ctx = await newContext();
      try {
        await ctx.addInitScript(() => { Object.defineProperty(navigator, "locks", { value: undefined, configurable: true }); });
        const one = await open(ctx);
        await ctx.setOffline(true);
        await queueOffline(one, `SIMUL NO LOCKS ${trial}`);
        const two = await open(ctx);
        await expect(entry(two, `SIMUL NO LOCKS ${trial}`)).toHaveAttribute("data-state", "queued");
        await ctx.setOffline(false);
        await Promise.all([entry(one, `SIMUL NO LOCKS ${trial}`).getByRole("button", { name: "Send now" }).click().catch(() => {}), entry(two, `SIMUL NO LOCKS ${trial}`).getByRole("button", { name: "Send now" }).click().catch(() => {})]);
        await expect(entries(one)).toHaveCount(0, { timeout: 15_000 });
        await expect(entries(two)).toHaveCount(0, { timeout: 15_000 });
        const n = (await dispatchesOf([one, two], `SIMUL NO LOCKS ${trial}`)).length;
        tally[n] = (tally[n] ?? 0) + 1;
        expect(n, `trial ${trial}`).toBeGreaterThanOrEqual(1);
        expect(n, `trial ${trial}`).toBeLessThanOrEqual(2); // never more than one per tab
      } finally { await ctx.close(); }
    }
    process.stdout.write(`[kf03-nolocks] simultaneous Send now in two tabs, 6 trials, dispatches per trial: ${JSON.stringify(tally)}\n`);
  }, 300_000);

  it("storage that fails in one tab: that tab sends nothing and says so; the note stays queued for the other tab, which sends it once", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(one, "STORAGE FAILS IN ONE TAB");
      const two = await open(ctx);
      await expect(entry(two, "STORAGE FAILS IN ONE TAB")).toHaveAttribute("data-state", "queued");
      await h(one, "breakStorage('throw')");
      await ctx.setOffline(false); // both tabs try. The one whose storage fails must not send. If it won the note's lock first, the other tab found the lock taken and sent nothing either: the note is then simply still waiting.
      await one.waitForTimeout(1500);
      expect((await posts(one)).length, "the tab whose storage fails dispatched something").toBe(0);
      const early = await dispatchesOf([one, two], "STORAGE FAILS IN ONE TAB");
      expect(early.length).toBeLessThanOrEqual(1);
      if (early.length === 0) { // nothing was lost: it is still queued, and a deliberate Send now in the healthy tab sends it once
        await expect(entry(two, "STORAGE FAILS IN ONE TAB")).toHaveAttribute("data-state", "queued");
        await entry(two, "STORAGE FAILS IN ONE TAB").getByRole("button", { name: "Send now" }).click();
      }
      await expect(entries(two)).toHaveCount(0, { timeout: 15_000 });
      expect(await dispatchesOf([one, two], "STORAGE FAILS IN ONE TAB")).toHaveLength(1);
      await h(one, "fixStorage()");
    } finally { await ctx.close(); }
  });

  it("storage that fails in every tab: nothing is sent, the note stays queued on screen and on disk, and it is sent once when storage works", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(one, "STORAGE FAILS EVERYWHERE");
      const two = await open(ctx);
      await expect(entry(two, "STORAGE FAILS EVERYWHERE")).toHaveAttribute("data-state", "queued");
      await h(one, "breakStorage('throw')"); await h(two, "breakStorage('throw')");
      await ctx.setOffline(false);
      await one.waitForTimeout(1200);
      expect(await dispatchesOf([one, two], "STORAGE FAILS EVERYWHERE")).toHaveLength(0);
      await expect(entry(one, "STORAGE FAILS EVERYWHERE")).toHaveAttribute("data-state", "queued");
      await expect(entry(two, "STORAGE FAILS EVERYWHERE")).toHaveAttribute("data-state", "queued");
      await h(one, "fixStorage()"); await h(two, "fixStorage()");
      await entry(one, "STORAGE FAILS EVERYWHERE").getByRole("button", { name: "Send now" }).click();
      await expect(entries(one)).toHaveCount(0, { timeout: 15_000 });
      expect(await dispatchesOf([one, two], "STORAGE FAILS EVERYWHERE")).toHaveLength(1);
    } finally { await ctx.close(); }
  });

  it("an unknown outcome is never sent on its own: not by reloads, new tabs, tabs that come back to the front, lost locks or repeated online events", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const one = await open(ctx);
      await ctx.setOffline(true);
      await queueOffline(one, "NEVER AUTOMATIC");
      await h(one, "mode.never = 1");
      await ctx.setOffline(false);
      await expect(entry(one, "NEVER AUTOMATIC")).toHaveAttribute("data-state", "sending");
      expect(await posts(one)).toHaveLength(1);
      await one.close(); // the tab goes away with the request out and no answer: the note may or may not have been saved
      const two = await open(ctx); const three = await open(ctx);
      await expect(entry(two, "NEVER AUTOMATIC")).toHaveAttribute("data-state", "unknown", { timeout: 10_000 });
      await expect(entry(three, "NEVER AUTOMATIC")).toHaveAttribute("data-state", "unknown", { timeout: 10_000 });
      for (let i = 0; i < 3; i++) {
        await ctx.setOffline(true); await ctx.setOffline(false);
        for (const p of [two, three]) await p.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("online")); window.dispatchEvent(new StorageEvent("storage", { key: null })); });
      }
      await two.reload(); await two.locator("[data-records]").waitFor();
      await three.waitForTimeout(800);
      expect(await posts(two)).toHaveLength(0);
      expect(await posts(three)).toHaveLength(0);
      for (const p of [two, three]) await expect(entry(p, "NEVER AUTOMATIC")).toHaveAttribute("data-state", "unknown");
    } finally { await ctx.close(); }
  });
});

describe("KF-03 tabs: competing tabs cannot overwrite entries or bring back what was removed", () => {
  it("a stale tab adds a note while another tab already added one: both are kept", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    await freezeStorageEvents(ctx);
    try {
      await ctx.setOffline(true);
      const one = await open(ctx); const two = await open(ctx);
      await two.evaluate("window.__freeze = true");
      await queueOffline(one, "FROM ONE");
      await expect(entries(two)).toHaveCount(0); // two has not heard
      await queueOffline(two, "FROM TWO"); // two writes on top of a document that already holds ONE's note
      expect(await texts(two)).toEqual(["FROM ONE", "FROM TWO"]);
      await expect(entry(two, "FROM ONE")).toHaveCount(1);
      await two.evaluate("window.__freeze = false");
      await one.bringToFront();
      await expect.poll(() => texts(one)).toEqual(["FROM ONE", "FROM TWO"]);
      await expect(entries(one)).toHaveCount(2, { timeout: 5000 });
    } finally { await ctx.close(); }
  });

  it("a stale tab never brings back a note another tab discarded or sent", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    await freezeStorageEvents(ctx);
    try {
      await ctx.setOffline(true);
      const one = await open(ctx);
      await queueOffline(one, "GONE ONE"); await queueOffline(one, "KEPT");
      const two = await open(ctx);
      await expect(entries(two)).toHaveCount(2);
      await two.evaluate("window.__freeze = true");
      await entry(one, "GONE ONE").getByRole("button", { name: "Discard" }).click(); // a deliberate discard in tab one
      await expect.poll(() => texts(one)).toEqual(["KEPT"]);
      await expect(entry(two, "GONE ONE")).toHaveCount(1); // tab two is stale and still lists it
      await queueOffline(two, "ADDED BY STALE TAB"); // its next write must not put the discarded note back
      expect(await texts(two)).toEqual(["ADDED BY STALE TAB", "KEPT"]);
      await expect(entry(two, "GONE ONE")).toHaveCount(0);
      await two.evaluate("window.__freeze = false");
      await two.reload(); await two.locator("[data-records]").waitFor();
      await expect.poll(() => texts(two)).toEqual(["ADDED BY STALE TAB", "KEPT"]);
      await one.reload(); await one.locator("[data-records]").waitFor();
      expect(await texts(one)).toEqual(["ADDED BY STALE TAB", "KEPT"]);
    } finally { await ctx.close(); }
  });

  it("two tabs adding notes at the same time end with every note, in both tabs and on disk", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      await ctx.setOffline(true);
      const one = await open(ctx); const two = await open(ctx);
      const many = async (p: Page, tag: string) => { for (let i = 1; i <= 6; i++) await queueOffline(p, `${tag}${i}`); };
      await Promise.all([many(one, "A"), many(two, "B")]);
      await settle(one);
      const expected = ["A1", "A2", "A3", "A4", "A5", "A6", "B1", "B2", "B3", "B4", "B5", "B6"];
      await expect.poll(() => texts(one)).toEqual(expected);
      await expect(entries(one)).toHaveCount(12, { timeout: 10_000 });
      await expect(entries(two)).toHaveCount(12, { timeout: 10_000 });
    } finally { await ctx.close(); }
  });

  it("a deliberate discard removes only the chosen note: the other notes and the draft being typed stay, in every tab", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      await ctx.setOffline(true);
      const one = await open(ctx);
      await queueOffline(one, "DISCARD ME"); await queueOffline(one, "KEEP ME");
      await fill(one, "STILL TYPING");
      const two = await open(ctx);
      await expect(entries(two)).toHaveCount(2);
      await entry(two, "DISCARD ME").getByRole("button", { name: "Discard" }).click();
      await expect(entries(two)).toHaveCount(1);
      await expect(entries(one)).toHaveCount(1, { timeout: 5000 });
      await expect(entry(one, "KEEP ME")).toHaveCount(1);
      await expect(one.getByLabel("Comment *")).toHaveValue("STILL TYPING");
    } finally { await ctx.close(); }
  });

  it("another event's queue for the same account is neither shown nor changed", async (c) => {
    if (SKIP(c)) return;
    const ctx = await newContext();
    try {
      const page = await open(ctx);
      const key = "kramflow-draft:records:manager-a:other-event:queue";
      const id = "11111111-2222-4333-8444-555555555555";
      const value = JSON.stringify({ v: 1, userId: "manager-a", eventId: "other-event", kind: "queue", savedAt: Date.now(), data: { entries: [{ id, seq: 1, kind: "comment", data: { body: "OTHER EVENT NOTE" }, createdAt: Date.now(), state: "queued", note: null }], gone: {} } });
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, value]);
      await ctx.setOffline(true);
      await queueOffline(page, "THIS EVENT");
      await page.reload(); await page.locator("[data-records]").waitFor();
      await settle(page);
      await expect(page.locator("body")).not.toContainText("OTHER EVENT NOTE");
      expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).data.entries[0].state, key)).toBe("queued");
      await ctx.setOffline(false);
      await expect(entries(page)).toHaveCount(0, { timeout: 15_000 });
      expect(await page.evaluate((k) => localStorage.getItem(k) !== null, key)).toBe(true);
      expect((await posts(page)).some((p) => p.body?.data?.body === "OTHER EVENT NOTE")).toBe(false);
    } finally { await ctx.close(); }
  });
});
