// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// R2-F1 / R2-F2, mounted: the real RecordsView and real mutation tracker, StrictMode, real identity primitives and createRecord model behind a deferred disposable transport. Not a database.
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function open(cfg: Record<string, unknown> = {}, clock = true): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1100, height: 1000 } });
  if (clock) await page.clock.install();
  page.on("pageerror", (e) => console.warn("[r2 pageerror]", (e.stack ?? String(e)).slice(0, 400)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("[data-records]").waitFor();
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const task = (p: Page) => p.getByLabel("Task *");
const reason = (p: Page) => p.getByLabel("What happened *");
const B_TEXT = "UNSAVED B: keep this exception reason";
const goRun = async (p: Page) => { await p.getByRole("button", { name: "Run record" }).click(); await reason(p).waitFor(); };
const goCollab = async (p: Page) => { await p.getByRole("button", { name: "Collaboration" }).click(); await p.getByRole("button", { name: "Task", exact: true }).click(); await task(p).waitFor(); };
const posts = async (p: Page) => (await h<{ method: string; body: { kind?: string } | null }[]>(p, "log()")).filter((c) => c.method === "POST");
const draftKeys = async (p: Page) => h<Record<string, string>>(p, "storage()");

async function setupAB(page: Page, mode: "late" | "early") {
  await h(page, "mode.hold = 1");
  await task(page).fill("Task A");
  await page.getByRole("button", { name: "Add task" }).click();
  if (mode === "late") await page.clock.runFor(16_000); // A passes its deadline: unknown
  await goRun(page);
  await reason(page).fill(B_TEXT);
  await h(page, "mode.never = 1");
  await page.getByRole("button", { name: "Add operational exception" }).click();
  await expect.poll(async () => (await h<{ status: number }[]>(page, "log()")).some((c) => c.status === -2)).toBe(true); // B was sent and will never be answered
  expect(await h<number>(page, "held()")).toBe(1); // A is held
}

describe("R2-F2: a late answer for A never touches B", () => {
  for (const mode of ["late", "early"] as const) it(`${mode === "late" ? "after A's deadline" : "before A's deadline"}: releasing A clears only A; B's field, stored draft and unresolved attempt survive; backend has only A`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await setupAB(page, mode);
    await h(page, "release(0)");
    await expect(page.locator("[data-late-note]")).toContainText("Add task");
    await expect(reason(page)).toHaveValue(B_TEXT);
    expect(JSON.stringify(await draftKeys(page))).toContain(B_TEXT);
    await expect(page.getByRole("button", { name: /Waiting for an answer/ })).toBeDisabled(); // B still unresolved
    expect((await h<unknown[]>(page, "records()"))).toHaveLength(1);
    await goCollab(page);
    await expect(task(page)).toHaveValue(""); // A's own draft was cleared (nothing typed in it since)
    expect(JSON.stringify(await draftKeys(page))).not.toContain("Task A");
  });
  it("a successful deliberate replay of A clears only A's draft, never B's", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.lose = 1");
    await task(page).fill("Task A");
    await page.getByRole("button", { name: "Add task" }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown");
    await goRun(page);
    await reason(page).fill(B_TEXT);
    await h(page, "mode.never = 1");
    await page.getByRole("button", { name: "Add operational exception" }).click();
    await page.locator('[data-mutation-attempt="create:task"]').getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-late-note]")).toContainText("Add task");
    await expect(reason(page)).toHaveValue(B_TEXT);
    expect(JSON.stringify(await draftKeys(page))).toContain(B_TEXT);
    expect((await h<unknown[]>(page, "records()"))).toHaveLength(1);
  });
  it("switching back and forth keeps each kind's own draft; A's late confirmation after newer typing in A keeps the newer text", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.hold = 1");
    await task(page).fill("Task A");
    await page.getByRole("button", { name: "Add task" }).click();
    await goRun(page); await reason(page).fill("B draft one");
    await goCollab(page);
    await task(page).fill("Task A and newer words");
    await goRun(page);
    await expect(reason(page)).toHaveValue("B draft one");
    await goCollab(page);
    await h(page, "release(0)");
    await expect(page.locator("[data-late-note]")).toContainText("What you typed since was kept");
    await expect(task(page)).toHaveValue("Task A and newer words");
    await goRun(page);
    await expect(reason(page)).toHaveValue("B draft one");
  });
  it("A's refusal arriving while the person is on B does not overwrite B's errors or status", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await h(page, "mode.hold = 1");
    await task(page).fill("x".repeat(200)); // refused by validation (400) once the held answer is released
    await page.getByRole("button", { name: "Add task" }).click();
    await goRun(page); await reason(page).fill(B_TEXT);
    await h(page, "release(0)");
    await expect(page.locator("[data-late-note]")).toContainText("Check the highlighted fields");
    await expect(reason(page)).toHaveValue(B_TEXT);
    await expect(page.locator("[role=alert]").filter({ hasText: "at most 160" })).toHaveCount(0); // A's field error is not shown on B's form
  });
});

describe("R2-F1 on the Records screen: a refused resend keeps the original unknown", () => {
  it("committed-first/lost, resend refused 403: still unknown with a resend note, Add stays blocked, backend has ONE record; after access returns the exact replay settles with still ONE", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, false);
    await h(page, "mode.lose = 1");
    await task(page).fill("Call the venue");
    await page.getByRole("button", { name: "Add task" }).click();
    const n = page.locator("[data-mutation-attempt]").first();
    await expect(n).toHaveAttribute("data-phase", "unknown");
    await h(page, "mode.deny = 1");
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-retry-note]")).toContainText("says nothing about whether the first request was applied");
    await expect(n).toHaveAttribute("data-phase", "unknown");
    await expect(page.getByRole("button", { name: /Waiting for an answer/ })).toBeDisabled();
    expect((await h<unknown[]>(page, "records()"))).toHaveLength(1);
    await page.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(n).toContainText("lists this task now");
    await page.getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-late-note]")).toContainText("the server confirmed it");
    expect((await h<unknown[]>(page, "records()"))).toHaveLength(1);
    const ps = await posts(page);
    expect(new Set(ps.map((p) => (p.body as { id?: string }).id)).size).toBe(1);
  });
});

describe("KF-202/264: durable non-critical note queue", () => {
  const seed = [{ id: "t0", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "Anchor" } }];
  const fillComment = async (p: Page, text: string) => { await p.getByLabel("About").selectOption("record"); await p.getByLabel("Target *").fill("t0"); await p.getByLabel("Comment *").fill(text); };
  const q = (p: Page) => p.locator("[data-queue-entry]");
  it("offline: the note is kept on this device and says NOT sent; it survives a reload; online sends it exactly once; the queue empties", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed }, false);
    await page.context().setOffline(true);
    await fillComment(page, "Offline note about the anchor");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.locator("main")).toContainText("has NOT been sent");
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    expect((await posts(page)).length).toBe(0);
    await page.reload(); // still offline
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveCount(1);
    await expect(q(page)).toContainText("Waiting to send");
    await page.context().setOffline(false);
    await expect(q(page)).toHaveCount(0);
    expect((await h<unknown[]>(page, "records()")).filter((r) => (r as { kind: string }).kind === "comment")).toHaveLength(1);
    expect((await posts(page)).length).toBe(1);
  });
  it("an online report in a document that is unloading sends nothing; the note stays queued, and a later report sends it once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed }, false);
    await page.context().setOffline(true);
    await fillComment(page, "Offline note during a reload");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    // What Chrome was recorded doing on reload under offline emulation: beforeunload, then "online" with onLine true.
    await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300))); // long enough for a send to have started
    expect((await posts(page)).length).toBe(0);
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    // The unload did not happen: the person carries on, and the next report delivers the note.
    await page.keyboard.press("Shift");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(q(page)).toHaveCount(0);
    expect((await posts(page)).length).toBe(1);
  });
  it("never offers anything live: a kind that is not a note is not queued offline", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "task" }, false);
    await page.context().setOffline(true);
    await task(page).fill("Not a note");
    await page.getByRole("button", { name: "Add task" }).click();
    await expect(page.locator("[data-queue-entry]")).toHaveCount(0);
  });
  it("an unknown outcome survives a reload, is NOT resent automatically, and a deliberate exact resend creates exactly one note", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed }, false);
    await h(page, "mode.lose = 1");
    await fillComment(page, "Lost answer note");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await page.waitForTimeout(300);
    expect((await h<unknown[]>(page, "log()")).filter((c) => (c as { method: string }).method === "POST")).toHaveLength(0); // the reload lost the tracker's log: nothing was resent
    await q(page).getByRole("button", { name: "Send the same request again" }).click();
    await expect(q(page)).toHaveCount(0);
    expect((await h<unknown[]>(page, "records()")).filter((r) => (r as { kind: string }).kind === "comment")).toHaveLength(1);
  });
  it("identity change (KF-17 rule): account A's queued note stays on the device for A only; B sees none of its text, entry or count, nothing is sent for it, and A gets it back", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed }, false);
    await page.context().setOffline(true);
    await fillComment(page, "PRIVATE QUEUED TEXT");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(q(page)).toHaveAttribute("data-state", "queued"); // really in the queue, not only a typed draft
    expect(Object.keys(await h<object>(page, "storage()")).some((k) => k.endsWith(":queue"))).toBe(true);
    expect(JSON.stringify(await h(page, "storage()"))).toContain("PRIVATE QUEUED TEXT");
    await h(page, "setIdentity('viewer-b','viewer')");
    await page.waitForTimeout(200);
    // Nothing of A is shown to B: not the text, not the entry, not a count or a state word.
    await expect(page.locator("[data-queue-entry]")).toHaveCount(0);
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("PRIVATE QUEUED TEXT");
    expect(bodyText).not.toMatch(/waiting to send|Sending now|may or may not have been saved/);
    // Nothing is filed under B, and A's value is still A's (retained, not removed by the change).
    const all = (await h<Record<string, string>>(page, "storage()"));
    expect(Object.entries(all).filter(([k]) => k.startsWith("kramflow-draft:records:viewer-b:")).map(([, v]) => v).join("")).not.toContain("PRIVATE QUEUED TEXT");
    expect(Object.entries(all).filter(([k]) => k.startsWith("kramflow-draft:records:manager-a:")).map(([, v]) => v).join("")).toContain("PRIVATE QUEUED TEXT");
    // The connection returns while B is signed in: nothing is sent for A's note.
    await page.context().setOffline(false);
    await page.waitForTimeout(600);
    expect((await h<{ method: string }[]>(page, "log()")).filter((c) => c.method === "POST")).toHaveLength(0);
    // Back as A: the note is recovered (still waiting, never sent while B was here), and the next connection report delivers it under A, once.
    await h(page, "setIdentity('manager-a','manager')");
    await expect(q(page)).toHaveCount(1);
    await expect(q(page)).toContainText("PRIVATE QUEUED TEXT");
    expect((await h<{ method: string }[]>(page, "log()")).filter((c) => c.method === "POST")).toHaveLength(0);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(q(page)).toHaveCount(0);
    expect((await h<{ kind: string }[]>(page, "records()")).filter((r) => r.kind === "comment")).toHaveLength(1);
  });

});
