// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "./build";
import * as holder from "./holder-scenarios";

// Mounted tests of the ACTUAL Remote page: its compact authority strip, takeover / request / hand-over controls and
// the unresolved-command banners, with the REAL live store, command client and authority hook, in a real Chromium
// with real keystrokes. Fixture transport only (see fixture.ts): the shared running show is never touched.
//   npx vitest run qa/run-authority
const SHOTS = process.env.RUN_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("entry-remote.tsx");
  ({ browser, skipReason, dir } = prepared);
}, 90_000);
afterAll(async () => {
  await prepared?.close();
});
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11";
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
type Cfg = { skewMs?: number; time?: "ok" | "fail" | "hang"; role?: string; row?: Record<string, unknown>; authority?: Record<string, unknown> | null };
async function open(cfg: Cfg = {}, size = { width: 390, height: 844 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[remote-authority pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.getByRole("button", { name: /Next cue/ }).waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
const calls = (page: Page) => h<Call[]>(page, "(x)=>x.calls()");
const patches = async (page: Page) => (await calls(page)).filter((c) => c.method === "PATCH");
const reply = (page: Page, i: number, status: number, body: unknown) => page.evaluate(`window.__h.json(${i}, ${status}, ${JSON.stringify(body)})`);
const rowWith = (patch: Record<string, unknown>, version = 21) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version, controller_id: null, controller_claimed_at: null, ...patch });
const strip = (page: Page) => page.locator("[data-authority]");
const authorityFor = (controllerId: string | null, claimedAt: string | null, extra: Record<string, unknown> = {}) => ({ ok: true, serverNow: new Date().toISOString(), controllerId, claimedAt, version: 20, holder: null, request: null, capabilities: { receipts: false }, ...extra });

describe("Remote authority, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[remote-authority mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("nobody holds it: Take Control claims once with a command id and no force; the compact strip then says this device has control", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect(strip(page)).toHaveAttribute("data-authority", "none");
    await page.getByRole("button", { name: "Take Control" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    const sent = (await patches(page))[0].body!;
    expect(sent).toMatchObject({ action: "claimControl", clientId: ME, force: false });
    expect(String(sent.commandId)).toMatch(/^[0-9a-f-]{36}$/);
    await reply(page, 0, 200, { ok: true, state: rowWith({ controller_id: ME, controller_claimed_at: new Date().toISOString() }, 22) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await expect(strip(page)).toContainText("You have control");
    await expect(strip(page)).not.toContainText("This device"); // compact form
    await page.close();
  }, 40_000);

  it("another holder: name only when bound; Ask for control is keyboard-operable and then says it is waiting", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Ravi", bound: true } }) });
    await expect(strip(page)).toContainText("Ravi has control");
    await page.getByRole("button", { name: "Ask for control" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "requestControl", clientId: ME });
    await reply(page, 0, 200, { ok: true, requested: true });
    await expect(page.getByRole("button", { name: /Asked\. Waiting for them/ })).toBeDisabled();
    await page.close();
    const unbound = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Someone Else", bound: false } }) });
    await expect(strip(unbound)).toContainText("Another operator has control");
    await expect(unbound.getByText("Someone Else")).toHaveCount(0);
    await unbound.close();
  }, 40_000);

  it("take over needs a reason: keyboard-operable dialog, 'Other' blocked until words are typed, claim carries force and the reason; Escape cancels with nothing sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Ravi", bound: true } }) });
    await page.getByRole("button", { name: "Take Over…" }).click();
    const dlg = page.getByRole("dialog", { name: "Take over control?" });
    await expect(dlg).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    expect(await patches(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Take Over…" }).click();
    await dlg.getByRole("radio", { name: "Other" }).check();
    await expect(dlg.getByRole("button", { name: "Take Over" })).toBeDisabled();
    await dlg.getByLabel("Reason detail").click();
    await page.keyboard.type("Tablet died");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "claimControl", force: true, reason: "Tablet died" });
    await page.close();
  }, 40_000);

  it("lapsed lease: plain Take Control (no force, no reason); a toast 'Take Over' action from a refused Next opens the reason dialog instead of forcing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(60) }), authority: authorityFor(OTHER, ago(60)) });
    await expect(strip(page)).toHaveAttribute("data-authority", "lapsed");
    await page.getByRole("button", { name: "Take Control" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    const body = (await patches(page))[0].body!;
    expect(body).toMatchObject({ action: "claimControl", force: false });
    expect(body).not.toHaveProperty("reason");
    await page.close();
    const held = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6)) });
    await held.getByRole("button", { name: /Next cue/ }).click({ force: true });
    await held.getByRole("button", { name: "Take Over", exact: true }).first().click();
    await expect(held.getByRole("dialog", { name: "Take over control?" })).toBeVisible();
    expect(await patches(held)).toHaveLength(0); // opening the dialog sent nothing
    await held.close();
  }, 40_000);

  it("the holder sees who asks and hands over to that exact device; 'Keep control' hides it and sends nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const req = { fromClientId: "op-req22222", name: "Priya", at: ago(10) };
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { request: req }) });
    await expect(strip(page)).toContainText("Priya asks for control.");
    await page.getByRole("button", { name: "Hand over" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "handoffControl", clientId: ME, toClientId: "op-req22222" });
    await page.close();
    const keep = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { request: req }) });
    await keep.getByRole("button", { name: "Keep control" }).click();
    await expect(keep.getByText("Priya asks for control.")).toHaveCount(0);
    expect(await patches(keep)).toHaveLength(0);
    await keep.close();
  }, 40_000);

  it("a lost answer for Next: banner says it MAY have applied, nothing is resent; Check, dismiss; a second lost command adds a second banner without erasing the first", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(0)");
    const banners = page.locator("[data-unresolved-command]");
    await expect(banners).toHaveCount(1);
    await expect(banners.first()).toContainText("Next may or may not have gone through.");
    await banners.first().getByRole("button", { name: "Check", exact: true }).click();
    await expect.poll(async () => (await calls(page)).filter((c) => c.url.startsWith("/api/live/commands/")).length).toBe(1);
    await reply(page, 1, 200, { ok: true, status: "unavailable", reason: "receipts_off" });
    await expect(banners.first()).toContainText("does not record command ids");
    await page.getByRole("button", { name: /Hold/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(2);
    await page.evaluate("window.__h.reject(2)");
    await expect(banners).toHaveCount(2);
    await banners.first().getByRole("button", { name: "I've checked" }).click();
    await expect(banners).toHaveCount(1);
    await expect(banners.first()).toContainText("Hold/Resume may or may not");
    expect(await patches(page)).toHaveLength(2);
    await page.close();
  }, 40_000);

  it("receipts on: the original carries requireReceipt, 'Send the same command again' reuses the SAME body; a server that now refuses it (receipts_required) keeps the banner, says the retry was refused and the first result is unknown", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { capabilities: { receipts: true } }) });
    await expect.poll(async () => (await calls(page)).length).toBeGreaterThanOrEqual(0);
    await page.waitForTimeout(500); // the first authority poll sets the receipts hint
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "next", requireReceipt: true });
    await page.evaluate("window.__h.reject(0)");
    const banner = page.locator("[data-unresolved-command]");
    await banner.getByRole("button", { name: "Send the same command again" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(2);
    const [a, b] = await patches(page);
    expect(b.body).toEqual(a.body);
    await reply(page, 1, 409, { ok: false, code: "receipts_required", error: "This command needs an atomic receipt and the server cannot keep one right now. Nothing was applied." });
    await expect(banner).toHaveCount(1); // R2: a refused retry does not settle the first attempt
    await expect(banner.locator("[data-retry-refused]")).toBeVisible();
    expect(await patches(page)).toHaveLength(2);
    await page.close();
  }, 40_000);

  it("clock trust on Remote: device 120 s behind shows a 60 s old lease as lapsed even while the authority poll fails; an unsynced clock says the age cannot be checked", async (ctx) => {
    if (SKIP(ctx)) return;
    const srv = (s: number, skew: number) => new Date(Date.now() + skew - s * 1000).toISOString();
    const page = await open({ skewMs: 120_000, authority: null, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(60, 120_000) }) });
    await expect(strip(page)).toHaveAttribute("data-authority", "lapsed");
    await page.close();
    const ahead = await open({ skewMs: -120_000, authority: null, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(10, -120_000) }) });
    await expect(strip(ahead)).toHaveAttribute("data-authority", "other");
    await expect(strip(ahead)).toContainText(/renewed (9|1\d)s ago/);
    await ahead.close();
    const unsynced = await open({ time: "fail", row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(60) }), authority: authorityFor(OTHER, ago(60)) });
    await expect(strip(unsynced)).toContainText("renewal age can't be checked");
    await expect(unsynced.getByRole("button", { name: "Take Control" })).toHaveCount(0);
    await unsynced.close();
  }, 60_000);

  it("unknown is not healthy on Remote either: when the live link drops the strip says it cannot tell", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await page.evaluate("window.__h.channel('CLOSED')");
    await expect(strip(page)).toHaveAttribute("data-authority", "unknown");
    await page.evaluate("window.__h.channel('SUBSCRIBED')");
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await page.close();
  }, 40_000);

  it("a non-owner sees why they cannot drive and no authority actions", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ role: "editor", row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }) });
    await expect(strip(page)).toHaveAttribute("data-authority", "read-only");
    await expect(page.getByRole("button", { name: "Take Control" })).toHaveCount(0);
    await page.close();
  }, 40_000);

  for (const size of [
    { width: 390, height: 844 },
    { width: 1024, height: 600 },
  ]) {
    it(`fits ${size.width}x${size.height}: strip, banners and the big transport buttons stay in view with no sideways scroll`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(40) }), authority: authorityFor(OTHER, ago(40), { holder: { name: "Ravi Chandrasekharan-Iyer", bound: true } }) }, size);
      const noOverflow = () => page.evaluate("document.documentElement.scrollWidth <= window.innerWidth");
      expect(await noOverflow()).toBe(true);
      await expect(strip(page)).toContainText("renewal is late");
      for (const name of [/Next cue/, /Previous|Back/, /Hold|Resume/]) {
        const b = page.getByRole("button", { name }).first();
        await expect(b).toBeVisible();
        const box = (await b.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      }
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `remote-authority-other-${size.width}x${size.height}.png`) });
      }
      await page.evaluate(`window.__h.push({ controller_id: '${ME}', controller_claimed_at: '${new Date().toISOString()}' })`);
      await page.getByRole("button", { name: /Next cue/ }).click({ force: true });
      await expect.poll(async () => (await patches(page)).length).toBe(1);
      await page.evaluate("window.__h.reject(0)");
      await expect(page.locator("[data-unresolved-command]")).toBeVisible();
      expect(await noOverflow()).toBe(true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `remote-authority-unresolved-${size.width}x${size.height}.png`) });
      await page.close();
    }, 40_000);
  }
});

describe("Remote: cached authority metadata is bound to the exact current holder (R2/F2)", () => {
  const o = (cfg: Record<string, unknown>) => open(cfg as never, { width: 390, height: 844 });
  for (const mode of ["fail", "hang"] as const) {
    it(`holder changes Alice to Bob while the authority poll ${mode === "fail" ? "fails" : "hangs"}: Alice's name is never shown for Bob, not even for one frame`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await holder.holderChange(o, mode);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `remote-holder-after-change-${mode}.png`) });
      }
      await page.close();
    }, 40_000);
  }
  it("a delayed answer from the Alice-era poll cannot bind to Bob; Bob's own answer then names Bob", async (ctx) => {
    if (SKIP(ctx)) return;
    await holder.delayedOldAnswer(o);
  }, 40_000);
  it("release then reclaim by the same device: metadata is dropped at release and not restored by a failing poll", async (ctx) => {
    if (SKIP(ctx)) return;
    await holder.releaseReclaim(o);
  }, 40_000);
  it("a pending hand-over request is scoped to the lease it belonged to", async (ctx) => {
    if (SKIP(ctx)) return;
    await holder.requestScoping(o);
  }, 40_000);
  it("with the holder unchanged and every poll failing, the name ages out after the bounded time", async (ctx) => {
    if (SKIP(ctx)) return;
    await holder.expiry(o);
  }, 90_000);
});

describe("Remote: a refused retry keeps the original unknown outcome (R2/F1)", () => {
  it("applied-first/lost answer, then the retry is refused: the banner stays, says the retry was refused and the first result is unknown; no misleading toast; Check and dismiss still work", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { capabilities: { receipts: true } }) }, { width: 390, height: 844 });
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(0)");
    const banner = page.locator("[data-unresolved-command]");
    await banner.getByRole("button", { name: "Send the same command again" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(2);
    await reply(page, 1, 409, { ok: false, code: "receipts_required", error: "refused" });
    await expect(banner).toHaveCount(1);
    await expect(banner.locator("[data-retry-refused]")).toContainText("The retry was refused");
    await expect(banner.locator("[data-retry-refused]")).toContainText("first attempt's result is still unknown");
    await expect(page.getByText("still didn't go through")).toHaveCount(0);
    await expect(banner.getByRole("button", { name: "Check", exact: true })).toBeVisible();
    await expect(banner.getByRole("button", { name: "Send the same command again" })).toBeVisible(); // support may return
    // support returns: the same command goes again with the same body and settles
    await banner.getByRole("button", { name: "Send the same command again" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(3);
    const ps = await patches(page);
    expect(ps[2].body).toEqual(ps[0].body);
    await reply(page, 2, 200, { ok: true, replayed: true, receipt: { idempotent: true, commandId: ps[0].body!.commandId }, state: rowWith({ controller_id: ME, controller_claimed_at: ago(1) }, 30) });
    await expect(banner).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("RECOVERY on Remote (real store): after a missed change the compact banner says commands are stopped, a failed read keeps them stopped, and Retry with a good read ends it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: new Date().toISOString() }) });
    const banner = page.locator("[data-degraded]");
    await page.evaluate("window.__h.scriptReads(['fail']); window.__h.pushGap({ progress_by_session: { 'session-a': { currentOrder: 3, startedAt: new Date().toISOString() } } }, 2)");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await page.getByRole("button", { name: /Next cue/ }).click();
    expect(await patches(page)).toHaveLength(0); // refused by the store: nothing sent
    await banner.getByRole("button", { name: "Read the live state again" }).click();
    await expect(banner).toHaveCount(0);
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.close();
  }, 40_000);

  it("R2 RECOVERY on Remote (real store): Retry replaces a hung read without the hung request being answered", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: new Date().toISOString() }) });
    const banner = page.locator("[data-degraded]");
    await page.evaluate("window.__h.scriptReads(['hang']); window.__h.pushGap({ progress_by_session: { 'session-a': { currentOrder: 3, startedAt: new Date().toISOString() } } }, 2)");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await page.getByRole("button", { name: /Next cue/ }).click();
    expect(await patches(page)).toHaveLength(0);
    await page.waitForTimeout(1700);
    await banner.getByRole("button", { name: "Read the live state again" }).click();
    await expect(banner).toHaveCount(0);
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.close();
  }, 40_000);
});
