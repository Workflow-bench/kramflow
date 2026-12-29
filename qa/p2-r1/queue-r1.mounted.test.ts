// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Remaining-local R1 F1/F2: the REAL RecordsView, mutation tracker and identity primitives over a disposable transport (model, not a database). F1: a late answer for account A never writes into B's
// storage. F2: an earlier unknown outcome survives a refused/conflicting resend, a reload, and is never resent by itself.
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-records.tsx"), path.join(__dirname, "records-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
async function open(cfg: Record<string, unknown> = {}, clock = false): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1100, height: 1000 } });
  if (clock) await page.clock.install();
  page.on("pageerror", (e) => console.warn("[r1 pageerror]", (e.stack ?? String(e)).slice(0, 300)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("[data-records]").waitFor();
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const seed = [{ id: "t0", event_id: "fixture-event", kind: "task", state: "open", version: 1, created_by: "manager-a", data: { title: "Anchor" } }];
const fill = async (p: Page, text: string) => { await p.getByLabel("About").selectOption("record"); await p.getByLabel("Target *").fill("t0"); await p.getByLabel("Comment *").fill(text); };
const add = (p: Page) => p.getByRole("button", { name: "Add comment" }).click();
const q = (p: Page) => p.locator("[data-queue-entry]");
const storage = async (p: Page) => JSON.stringify(await h(p, "storage()"));
// KF-17: another account's work is RETAINED on the device (never handed to the account now signed in, never shown to it). So "nothing of A reaches B" is checked where B's work lives: the values filed under B, and what B's page shows.
const storageOf = async (p: Page, user: string) => JSON.stringify(Object.entries(await h<Record<string, string>>(p, "storage()")).filter(([k]) => k.startsWith(`kramflow-draft:records:${user}:`)));
// What B's screen holds of A's LOCAL work: queue entries and form fields. (A note that A really saved is a server record that B may legitimately read in the list; that is not local work.)
const showsNothingOfA = async (p: Page) => {
  expect((await q(p).allInnerTexts()).join(" ")).not.toContain(A_TEXT);
  expect((await p.locator("input, textarea").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).join(" ")).not.toContain(A_TEXT);
};
const posts = async (p: Page) => (await h<{ method: string }[]>(p, "log()")).filter((c) => c.method === "POST");
const A_TEXT = "PRIVATE NOTE OF ACCOUNT A";
const settle = (p: Page) => p.waitForTimeout(400);
// A send now waits for its note's cross-tab lock, so the attempt is made a moment AFTER the click, not inside it. Wait until no tab holds or waits for a lock: every attempt has then been made and has ended.
const idle = (p: Page) => expect.poll(() => p.evaluate(async () => { const q = await navigator.locks.query(); return (q.held?.length ?? 0) + (q.pending?.length ?? 0); })).toBe(0);

describe("F1: a late answer for account A never writes into account B's storage", () => {
  const inB = async (page: Page) => { await h(page, "setIdentity('viewer-b','viewer')"); await page.locator("[data-records]").waitFor(); await page.getByLabel("Comment *").waitFor().catch(() => {}); };
  it("A's send is held, the account switches to B, then A's answer is LOST: B's storage has no A text; B's own queued note is intact", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await h(page, "mode.holdFail = 1");
    await fill(page, A_TEXT);
    await add(page);
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await inB(page);
    await page.context().setOffline(true); // B writes a note of their own that waits on this device
    await fill(page, "B OWN WAITING NOTE");
    await add(page);
    await expect(q(page)).toHaveCount(1);
    expect(await storage(page)).toContain("B OWN WAITING NOTE");
    await h(page, "release()");
    await settle(page);
    const s = await storageOf(page, "viewer-b");
    expect(s).not.toContain(A_TEXT);
    expect(s).toContain("B OWN WAITING NOTE");
    await showsNothingOfA(page);
    await expect(q(page)).toHaveCount(1);
    await expect(q(page)).toContainText("B OWN WAITING NOTE");
  });
  it("first answer REFUSED late (403) and a late CONFIRMATION after the switch: nothing is written, shown or removed for B", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [mode, label] of [["holdDeny", "refused"], ["hold", "confirmed"]] as const) {
      const page = await open({ kind: "comment", seed });
      await h(page, `mode.${mode} = 1`);
      await fill(page, A_TEXT + label);
      await add(page);
      await expect.poll(() => h<number>(page, "held()")).toBe(1);
      await inB(page);
      await page.context().setOffline(true);
      await fill(page, "B DRAFT " + label);
      await add(page);
      await expect(q(page)).toHaveCount(1);
      await h(page, "release()");
      await settle(page);
      const s = await storageOf(page, "viewer-b");
      expect(s, label).not.toContain(A_TEXT);
      expect(s, label).toContain("B DRAFT " + label);
      await showsNothingOfA(page);
      await expect(q(page), label).toHaveCount(1);
      await page.close();
    }
  });
  it("timeout path: A's send never answers, the account switches, the deadline passes: still nothing of A in B's storage", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed }, true);
    await h(page, "mode.never = 1");
    await fill(page, A_TEXT);
    await add(page);
    await page.clock.runFor(1000);
    await inB(page);
    await page.clock.runFor(120_000);
    await settle(page);
    expect(await storageOf(page, "viewer-b")).not.toContain(A_TEXT);
    await showsNothingOfA(page);
    await expect(q(page)).toHaveCount(0);
  });
  it("replay path: A has an unknown queued note and presses 'send again'; the switch happens while it is in flight; the late answers (lost / refused / confirmed) change nothing for B", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const mode of ["holdFail", "holdDeny", "hold"]) {
      const page = await open({ kind: "comment", seed });
      await h(page, "mode.lose = 1");
      await fill(page, A_TEXT);
      await add(page);
      await expect(q(page)).toHaveAttribute("data-state", "unknown");
      await h(page, `mode.${mode} = 1`);
      await q(page).getByRole("button", { name: "Send the same request again" }).click();
      await expect.poll(() => h<number>(page, "held()")).toBe(1);
      await inB(page);
      await page.context().setOffline(true);
      await fill(page, "B ONLY " + mode);
      await add(page);
      await h(page, "release()");
      await settle(page);
      const s = await storageOf(page, "viewer-b");
      expect(s, mode).not.toContain(A_TEXT);
      expect(s, mode).toContain("B ONLY " + mode);
      await showsNothingOfA(page);
      await expect(q(page), mode).toHaveCount(1);
      await page.close();
    }
  });
  it("drain path: A's waiting notes start sending when the connection returns; the switch happens after the first; the drain does NOT continue into the second", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await page.context().setOffline(true);
    await fill(page, "A FIRST " + A_TEXT); await add(page);
    await fill(page, "A SECOND " + A_TEXT); await add(page);
    await expect(q(page)).toHaveCount(2);
    await h(page, "mode.hold = 1");
    await page.context().setOffline(false);
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await inB(page);
    await h(page, "release()");
    await settle(page);
    expect((await posts(page)).length).toBe(1); // only A's first request ever left; the continuation stopped
    expect(await storageOf(page, "viewer-b")).not.toContain(A_TEXT);
    await showsNothingOfA(page);
    expect(await storageOf(page, "manager-a"), "A's second note is retained for A, unsent").toContain("A SECOND");
  });
  it("access refusal path: A's send is held, access is refused (everything private is cleared), then A's answer is lost: nothing is written back", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await h(page, "mode.holdFail = 1");
    await fill(page, A_TEXT);
    await add(page);
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await h(page, "mode.refuseReads = true");
    await page.getByRole("button", { name: "Run record", exact: false }).first().click().catch(async () => { await page.getByRole("button", { name: /Crew|Collaboration/ }).first().click(); });
    await expect(page.getByText(/refus|permission|can.t use|don.t have/i).first()).toBeVisible({ timeout: 5000 }).catch(() => {});
    await h(page, "release()");
    await settle(page);
    expect(await storage(page)).not.toContain(A_TEXT);
  });
});

describe("F2: an original unknown outcome is never destroyed, relabelled or resent by a later retry", () => {
  const unknownNote = async (page: Page, text: string) => { await h(page, "mode.lose = 1"); await fill(page, text); await add(page); await expect(q(page).filter({ hasText: text })).toHaveAttribute("data-state", "unknown"); };
  it("refused resend: the entry stays unknown with its id and text, the retry is reported separately, the button stays; then a confirmed resend settles it once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await unknownNote(page, "ORIGINAL UNKNOWN NOTE");
    const id = await q(page).getAttribute("data-queue-entry");
    await h(page, "mode.deny = 1");
    await q(page).getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-retry-note]")).toContainText("says nothing about whether the first request was saved");
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await expect(q(page)).toHaveAttribute("data-queue-entry", id!);
    await expect(q(page)).toContainText("ORIGINAL UNKNOWN NOTE");
    await expect(q(page)).not.toContainText("text was removed");
    await expect(q(page).getByRole("button", { name: "Send the same request again" })).toBeVisible();
    expect(await storage(page)).toContain("ORIGINAL UNKNOWN NOTE");
    await q(page).getByRole("button", { name: "Send the same request again" }).click();
    await expect(q(page)).toHaveCount(0);
    expect((await h<{ kind: string }[]>(page, "records()")).filter((r) => r.kind === "comment")).toHaveLength(1); // exactly one, however many resends
  });
  it("it survives a reload with the retry refused in between, and a reload alone never resends it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await unknownNote(page, "SURVIVES RELOAD");
    await h(page, "mode.deny = 1");
    await q(page).getByRole("button", { name: "Send the same request again" }).click();
    await expect(page.locator("[data-retry-note]")).toBeVisible();
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await expect(q(page)).toContainText("SURVIVES RELOAD");
    await settle(page);
    expect(await posts(page)).toHaveLength(0);
  });
  it("adjacent entries: refusing the resend of one never touches its neighbours; the unknown ones are not drained automatically", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await unknownNote(page, "NOTE ONE");
    await page.reload(); // a second Add waits while the first has no answer in this session; the durable queue keeps it across the reload
    await page.locator("[data-records]").waitFor();
    await unknownNote(page, "NOTE TWO");
    await expect(q(page)).toHaveCount(2);
    await h(page, "mode.deny = 1");
    await q(page).filter({ hasText: "NOTE ONE" }).getByRole("button", { name: "Send the same request again" }).click();
    await expect(q(page).filter({ hasText: "NOTE ONE" }).locator("[data-retry-note]")).toBeVisible();
    await expect(q(page).filter({ hasText: "NOTE TWO" }).locator("[data-retry-note]")).toHaveCount(0);
    for (const t of ["NOTE ONE", "NOTE TWO"]) await expect(q(page).filter({ hasText: t })).toHaveAttribute("data-state", "unknown");
    const before = (await posts(page)).length;
    await page.context().setOffline(true); await page.context().setOffline(false); // the 'online' event drains only never-tried entries
    await settle(page);
    expect((await posts(page)).length).toBe(before); // nothing was sent by itself
    await q(page).filter({ hasText: "NOTE TWO" }).getByRole("button", { name: "Send the same request again" }).click();
    await expect(q(page).filter({ hasText: "NOTE TWO" })).toHaveCount(0);
    await expect(q(page).filter({ hasText: "NOTE ONE" })).toHaveAttribute("data-state", "unknown");
  });
  it("attempted status is written BEFORE transport: a first send that never answers is 'sending' on disk, and after a reload it is unknown (not never-sent) and is not delivered", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await h(page, "mode.never = 1");
    await fill(page, "IN FLIGHT AT RELOAD");
    await add(page);
    await expect.poll(async () => (await storage(page)).includes('\\"state\\":\\"sending\\"')).toBe(true);
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await expect(q(page)).not.toContainText("has not been sent");
    await settle(page);
    expect(await posts(page)).toHaveLength(0);
  });
  it("the same holds for an entry that was queued offline and whose first delivery was interrupted by a reload", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await page.context().setOffline(true);
    await fill(page, "OFFLINE THEN INTERRUPTED");
    await add(page);
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    await h(page, "mode.never = 1");
    await page.context().setOffline(false);
    await expect(q(page)).toHaveAttribute("data-state", "sending");
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await settle(page);
    expect(await posts(page)).toHaveLength(0);
  });
  it("discarding an unknown entry is a deliberate, warned step; 'Keep it' keeps it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await unknownNote(page, "DISCARD ME CAREFULLY");
    await q(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "may already be saved" })).toBeVisible();
    await page.getByRole("button", { name: "Keep it" }).click();
    await expect(q(page)).toHaveCount(1);
    await q(page).getByRole("button", { name: "Discard" }).click();
    await page.getByRole("button", { name: "Discard anyway" }).click();
    await expect(q(page)).toHaveCount(0);
  });
  it("a first-send refusal is different: the server definitely did not apply it, so the text stays in the FORM and the entry does not linger", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await h(page, "mode.deny = 1");
    await fill(page, "FIRST SEND REFUSED");
    await add(page);
    await expect(page.getByLabel("Comment *")).toHaveValue("FIRST SEND REFUSED");
    await expect(q(page)).toHaveCount(0);
  });
});

describe("R2-F1: durable persistence is a real prerequisite for transport", () => {
  const stored = async (p: Page) => JSON.parse(JSON.stringify(await h(p, "storage()"))) as Record<string, string>;
  const queueState = async (p: Page, text: string) => { const s = await stored(p); const k = Object.keys(s).find((x) => x.endsWith(":queue")); const entries = k ? (JSON.parse(s[k]).data.entries as { state: string; data: { body?: string } | null }[]) : []; return entries.find((e) => JSON.stringify(e.data).includes(text))?.state ?? null; };
  const waiting = async (page: Page, text: string) => { await page.context().setOffline(true); await fill(page, text); await add(page); await expect(q(page)).toHaveAttribute("data-state", "queued"); };
  it("a pre-existing queued note + setItem throwing: Send now and the online drain send NOTHING, the entry stays queued on disk and on screen, and a message says so; after storage works it is sent exactly once", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await waiting(page, "WAITING NOTE");
    await h(page, "breakStorage('throw')");
    await page.context().setOffline(false); // the 'online' drain tries first
    await settle(page);
    expect(await posts(page)).toHaveLength(0);
    await q(page).getByRole("button", { name: "Send now" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "was NOT sent" }).or(page.getByText(/NOT sent/)).first()).toBeVisible();
    await idle(page);
    expect(await posts(page)).toHaveLength(0);
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    await h(page, "fixStorage()");
    expect(await queueState(page, "WAITING NOTE")).toBe("queued"); // disk was never claimed to be anything else
    await q(page).getByRole("button", { name: "Send now" }).click();
    await expect(q(page)).toHaveCount(0);
    expect(await posts(page)).toHaveLength(1);
  });
  it("after the failed persistence a reload shows the note as never sent (it never left) and delivers it once when online; no phantom 'queued' for something that was sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await waiting(page, "RELOAD AFTER FAILURE");
    await h(page, "breakStorage('throw')");
    await q(page).getByRole("button", { name: "Send now" }).click().catch(() => {});
    // The attempt now waits for the note's cross-tab lock, so it is not made inside the click itself: wait for its OUTCOME (refused, nothing sent) before storage is repaired.
    await expect(page.getByText(/NOT sent/).first()).toBeVisible();
    await idle(page);
    await h(page, "fixStorage()");
    expect(await posts(page)).toHaveLength(0);
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "queued");
    expect(await posts(page)).toHaveLength(0);
  });
  it("online create with storage that throws / is denied / silently drops: NOT sent, the text stays in the form, a plain message, nothing stored; with working storage the same click sends once", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const how of ["throw", "denied", "silent"]) {
      const page = await open({ kind: "comment", seed });
      await fill(page, "ONLINE " + how);
      await h(page, `breakStorage('${how}')`);
      await add(page);
      await expect(page.getByText(/was NOT sent|NOT sent/).first()).toBeVisible();
      await expect(page.getByLabel("Comment *")).toHaveValue("ONLINE " + how);
      expect(await posts(page), how).toHaveLength(0);
      await expect(q(page), how).toHaveCount(0);
      await h(page, "fixStorage()");
      await add(page);
      await expect.poll(async () => (await posts(page)).length, { message: how }).toBe(1);
      await page.close();
    }
  });
  it("offline enqueue with failing storage does not claim a save and does not clear the form", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await page.context().setOffline(true);
    await fill(page, "OFFLINE NO STORAGE");
    await h(page, "breakStorage('throw')");
    await add(page);
    await expect(page.getByText(/NOT saved and NOT sent/)).toBeVisible();
    await expect(page.getByLabel("Comment *")).toHaveValue("OFFLINE NO STORAGE");
    await expect(q(page)).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("is saved on this device");
  });
  it("queue capacity: with 20 entries already waiting, an online note is NOT sent, the text stays, and the message says why", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await page.evaluate(() => {
      const entries = Array.from({ length: 20 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, seq: i + 1, kind: "comment", data: { body: `old ${i}` }, createdAt: Date.now(), state: "unknown", note: null }));
      localStorage.setItem("kramflow-draft:records:manager-a:fixture-event:queue", JSON.stringify({ v: 1, userId: "manager-a", eventId: "fixture-event", kind: "queue", savedAt: Date.now(), data: { entries } }));
    });
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveCount(20);
    await fill(page, "ONE TOO MANY");
    await add(page);
    await expect(page.getByText(/Too many notes are waiting on this device, so this one was NOT sent/)).toBeVisible();
    await expect(page.getByLabel("Comment *")).toHaveValue("ONE TOO MANY");
    expect(await posts(page)).toHaveLength(0);
  });
  it("controls: with working storage the attempted state is on disk before the request, the entry is removed after a confirmed answer, and an unanswered first send reloads as unknown and is not delivered", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await fill(page, "CONTROL OK");
    await add(page);
    await expect(page.getByLabel("Comment *")).toHaveValue("");
    await expect(q(page)).toHaveCount(0);
    expect(await posts(page)).toHaveLength(1);
    const b = await open({ kind: "comment", seed });
    await h(b, "mode.never = 1");
    await fill(b, "CONTROL UNANSWERED");
    await add(b);
    await expect.poll(() => queueState(b, "CONTROL UNANSWERED")).toBe("sending");
    await b.reload();
    await b.locator("[data-records]").waitFor();
    await expect(q(b)).toHaveAttribute("data-state", "unknown");
    await settle(b);
    expect(await posts(b)).toHaveLength(0);
  });
  it("storage that fails AFTER the attempt was safely recorded: the screen says unknown and warns that a reload may show an older status; the disk still says 'sending' (so a reload is unknown, never never-sent) and nothing is resent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ kind: "comment", seed });
    await h(page, "mode.holdFail = 1");
    await fill(page, "LATE STORAGE FAILURE");
    await add(page);
    await expect.poll(() => h<number>(page, "held()")).toBe(1);
    await h(page, "breakStorage('throw')");
    await h(page, "release()");
    await expect(page.getByText(/latest status of a note couldn.t be kept/)).toBeVisible();
    await h(page, "fixStorage()");
    expect(await queueState(page, "LATE STORAGE FAILURE")).toBe("sending");
    await page.reload();
    await page.locator("[data-records]").waitFor();
    await expect(q(page)).toHaveAttribute("data-state", "unknown");
    await settle(page);
    expect(await posts(page)).toHaveLength(0);
  });
});
