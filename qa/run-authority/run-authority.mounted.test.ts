// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "./build";
import * as holder from "./holder-scenarios";

// Mounted tests of the ACTUAL Run controls (authority strip, takeover dialog, hand-over, unresolved-command banners,
// clock-trust handling) with the REAL live store, command client and authority hook, in a real Chromium with real
// keystrokes. Only the Supabase client and fetch are replaced (see entry.tsx / fixture.ts): no server, database,
// display or broadcast. Skipped, loudly, where Chromium cannot launch:  npx vitest run qa/run-authority
const SHOTS = process.env.RUN_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("entry.tsx");
  ({ browser, skipReason, dir } = prepared);
}, 90_000);
afterAll(async () => {
  await prepared?.close();
});
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11";
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
type Cfg = { skewMs?: number; time?: "ok" | "fail" | "hang"; role?: string; row?: Record<string, unknown>; authority?: Record<string, unknown> | null; log?: Record<string, unknown>[] };
async function open(cfg: Cfg = {}, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[run-authority pageerror]", String(e).slice(0, 300)));
  page.on("console", (m) => m.type() === "error" && console.warn("[run-authority console]", m.text().slice(0, 300)));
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

describe("Run authority, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[run-authority mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("nobody holds it: Take Control sends one claim with a command id, no force; the strip then says this device has control", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect(strip(page)).toHaveAttribute("data-authority", "none");
    await page.getByRole("button", { name: "Take Control" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    const sent = (await patches(page))[0].body!;
    expect(sent).toMatchObject({ action: "claimControl", clientId: ME, force: false, eventId: "event-1" });
    expect(String(sent.commandId)).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent).not.toHaveProperty("reason");
    await reply(page, 0, 200, { ok: true, state: rowWith({ controller_id: ME, controller_claimed_at: new Date().toISOString() }, 22) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await expect(strip(page)).toContainText("You have control");
    await expect(strip(page)).toContainText("This device");
    await page.close();
  }, 40_000);

  it("another operator holds it: shows their name only because the claim record names their device, with device and renewal age", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Ravi", bound: true } }) });
    await expect(strip(page)).toHaveAttribute("data-authority", "other");
    await expect(strip(page)).toContainText("Ravi has control");
    await expect(strip(page)).toContainText("device other1");
    await expect(strip(page)).toContainText(/renewed \d+s ago/);
    await page.close();
    // a name that belongs to some other device is never shown as this lease's holder
    const p2 = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Someone Else", bound: false } }) });
    await expect(strip(p2)).toContainText("Another operator has control");
    await expect(p2.getByText("Someone Else")).toHaveCount(0);
    await p2.close();
  }, 40_000);

  it("take over needs a reason: the dialog is keyboard-operable, 'Other' without words is blocked, and the claim carries force and the reason", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Ravi", bound: true } }) });
    await page.getByRole("button", { name: "Take Over…" }).click();
    const dlg = page.getByRole("dialog", { name: "Take over control?" });
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText("Ravi still has control");
    await dlg.getByRole("radio", { name: "Other" }).check();
    await expect(dlg.getByRole("button", { name: "Take Over" })).toBeDisabled();
    await dlg.getByLabel("Reason detail").click();
    await page.keyboard.type("Tablet died");
    await expect(dlg.getByRole("button", { name: "Take Over" })).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "claimControl", force: true, reason: "Tablet died", clientId: ME });
    await reply(page, 0, 200, { ok: true, state: rowWith({ controller_id: ME, controller_claimed_at: new Date().toISOString() }, 22) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await expect(dlg).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("Escape cancels the takeover dialog and sends nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6)) });
    await page.getByRole("button", { name: "Take Over…" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Take over control?" })).toHaveCount(0);
    expect(await patches(page)).toHaveLength(0);
    await page.close();
  }, 40_000);

  it("a lapsed lease (no renewal for 60 s) is claimed with the plain button: no force and no reason", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(60) }), authority: authorityFor(OTHER, ago(60)) });
    await expect(strip(page)).toHaveAttribute("data-authority", "lapsed");
    await expect(strip(page)).toContainText("control has lapsed");
    await page.getByRole("button", { name: "Take Control" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    const body = (await patches(page))[0].body!;
    expect(body).toMatchObject({ action: "claimControl", force: false });
    expect(body).not.toHaveProperty("reason");
    await page.close();
  }, 40_000);

  it("Ask for control sends an advisory request and then says it is waiting", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6), { holder: { name: "Ravi", bound: true } }) });
    await page.getByRole("button", { name: "Ask for control" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "requestControl", clientId: ME });
    await reply(page, 0, 200, { ok: true, requested: true });
    await expect(page.getByRole("button", { name: /Asked\. Waiting for them/ })).toBeDisabled();
    await page.close();
  }, 40_000);

  it("the holder sees who is asking and hands over to that exact device in one command", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { holder: { name: "Me", bound: true }, request: { fromClientId: "op-req22222", name: "Priya", at: ago(10) } }) });
    await expect(strip(page)).toContainText("Priya asks for control.");
    await page.getByRole("button", { name: "Hand over" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "handoffControl", clientId: ME, toClientId: "op-req22222" });
    await page.close();
    const p2 = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { request: { fromClientId: "op-req22222", name: "Priya", at: ago(10) } }) });
    await p2.getByRole("button", { name: "Keep control" }).click();
    await expect(p2.getByText("Priya asks for control.")).toHaveCount(0);
    expect(await patches(p2)).toHaveLength(0);
    await p2.close();
  }, 40_000);

  it("unknown is not healthy: when the live link drops the strip says it cannot tell, and recovers when it returns", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await page.evaluate("window.__h.channel('CLOSED')");
    await expect(strip(page)).toHaveAttribute("data-authority", "unknown");
    await expect(strip(page)).toContainText("Control status unknown");
    await expect(strip(page)).not.toContainText("You have control");
    await page.evaluate("window.__h.channel('SUBSCRIBED')");
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await page.close();
  }, 40_000);

  it("a Realtime update that moves the lease to someone else changes the strip at once, and it never keeps showing 'you'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await expect(strip(page)).toHaveAttribute("data-authority", "mine");
    await page.evaluate(`window.__h.setAuthority(${JSON.stringify(authorityFor(OTHER, new Date().toISOString(), { holder: { name: "Ravi", bound: true } }))})`);
    await page.evaluate(`window.__h.push({ controller_id: '${OTHER}', controller_claimed_at: '${new Date().toISOString()}' })`);
    await expect(strip(page)).toHaveAttribute("data-authority", "other");
    await expect(strip(page)).not.toContainText("You have control");
    await page.close();
  }, 40_000);

  it("Next sends what the screen showed and a command id; a double click sends one request", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await page.getByRole("button", { name: /Next cue/ }).dblclick();
    await expect.poll(async () => (await patches(page)).length).toBeGreaterThanOrEqual(1);
    const ps = await patches(page);
    expect(ps).toHaveLength(1);
    expect(ps[0].body).toMatchObject({ action: "next", maxOrder: 4, clientId: ME, expected: { sessionId: "session-a", order: 2 } });
    expect(String(ps[0].body!.commandId)).toMatch(/^[0-9a-f-]{36}$/);
    await page.close();
  }, 40_000);

  it("a lost answer for Next: the banner says it MAY have applied, nothing is resent, Check explains the limit, and 'I've checked' clears it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(0)");
    const banner = page.locator("[data-unresolved-command]");
    await expect(banner).toContainText("Next may or may not have gone through.");
    await expect(banner).toContainText("It was not sent again.");
    await expect(page.getByText("Not sure that went through")).toBeVisible();
    await expect(banner.getByRole("button", { name: "Send the same command again" })).toHaveCount(0);
    expect(await patches(page)).toHaveLength(1);
    await banner.getByRole("button", { name: "Check", exact: true }).click();
    await expect.poll(async () => (await calls(page)).filter((c) => c.url.startsWith("/api/live/commands/")).length).toBe(1);
    await reply(page, 1, 200, { ok: true, status: "unavailable", reason: "receipts_off" });
    await expect(banner).toContainText("does not record command ids");
    await expect(banner.getByRole("button", { name: "Send the same command again" })).toHaveCount(0);
    await banner.getByRole("button", { name: "I've checked" }).click();
    await expect(banner).toHaveCount(0);
    expect(await patches(page)).toHaveLength(1); // still exactly one request
    await page.close();
  }, 40_000);

  it("when the server records command ids, Check can find the command and 'Send the same command again' reuses the SAME id", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { capabilities: { receipts: true } }) });
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(0)");
    const banner = page.locator("[data-unresolved-command]");
    await banner.getByRole("button", { name: "Check", exact: true }).click();
    await expect.poll(async () => (await calls(page)).filter((c) => c.url.startsWith("/api/live/commands/")).length).toBe(1);
    await reply(page, 1, 200, { ok: true, status: "not_recorded" });
    await expect(banner).toContainText("no record of this command");
    await banner.getByRole("button", { name: "Send the same command again" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(2);
    const [a, b] = await patches(page);
    expect(b.body).toEqual(a.body);
    await reply(page, 2, 200, { ok: true, replayed: true, receipt: { idempotent: true, commandId: a.body!.commandId }, state: rowWith({ controller_id: ME, controller_claimed_at: ago(1), progress_by_session: { "session-a": { currentOrder: 3, startedAt: null } } }, 22) });
    await expect(banner).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("a press on a stale screen is refused by the server with a plain message and the screen is corrected", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await reply(page, 0, 409, { ok: false, code: "state_changed", error: "The show moved on since you pressed this. Check the screen, then press again.", state: rowWith({ controller_id: ME, controller_claimed_at: ago(1), progress_by_session: { "session-a": { currentOrder: 3, startedAt: null } } }, 25) });
    await expect(page.getByText(/The show moved on since you pressed that/)).toBeVisible();
    await expect(page.locator("[data-unresolved-command]")).toHaveCount(0); // a definite refusal is not "unknown"
    expect(await patches(page)).toHaveLength(1); // not retried
    await page.close();
  }, 40_000);

  it("read-only roles see why they cannot drive and no authority actions", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ role: "editor", row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }) });
    await expect(strip(page)).toHaveAttribute("data-authority", "read-only");
    await expect(strip(page)).toContainText("You can watch the show but not run it (editor access).");
    await expect(page.getByRole("button", { name: "Take Control" })).toHaveCount(0);
    await page.close();
  }, 40_000);

  describe("clock trust (the age of a lease is judged only against the shared server reference)", () => {
    const srv = (secondsAgo: number, skewMs: number) => new Date(Date.now() + skewMs - secondsAgo * 1000).toISOString();

    it("device 120 s BEHIND the server: a lease 60 s old on the server is lapsed, and a failing authority poll does not turn it healthy", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ skewMs: 120_000, authority: null, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(60, 120_000) }) });
      await expect(strip(page)).toHaveAttribute("data-authority", "lapsed");
      await expect(strip(page)).toContainText(/no renewal for 6\d+s/);
      await expect(strip(page)).not.toContainText("renewed 0s ago");
      expect(await h<number>(page, "(x)=>x.authorityCalls()")).toBeGreaterThan(0); // the poll really ran, and failed
      await page.close();
    }, 40_000);

    it("device 120 s AHEAD of the server: a lease 10 s old on the server is healthy, not lapsed, even while polling fails", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ skewMs: -120_000, authority: null, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(10, -120_000) }) });
      await expect(strip(page)).toHaveAttribute("data-authority", "other");
      await expect(strip(page)).toContainText(/renewed (9|1\d)s ago/);
      await expect(strip(page)).not.toContainText("lapsed");
      await page.close();
    }, 40_000);

    it("first load before the clock has synced, and a clock that cannot sync: age is NOT judged, never shown healthy or lapsed", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const time of ["hang", "fail"] as const) {
        const page = await open({ time, skewMs: 120_000, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(60, 120_000) }), authority: authorityFor(OTHER, srv(60, 120_000)) });
        await expect(strip(page), time).toContainText("renewal age can't be checked");
        await expect(strip(page), time).not.toContainText("lapsed");
        await expect(strip(page), time).not.toContainText(/renewed \d+s ago/);
        await expect(page.getByRole("button", { name: "Take Control" }), time).toHaveCount(0); // no plain claim is suggested on a guess
        await page.close();
      }
      const mine = await open({ time: "fail", row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
      await expect(strip(mine)).toHaveAttribute("data-authority", "mine");
      await expect(strip(mine)).toContainText("renewal age can't be checked");
      await expect(strip(mine)).not.toContainText("last renewed 0s ago");
      await mine.close();
    }, 60_000);

    it("recovery: once the clock syncs the same lease is judged", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ time: "fail", skewMs: 120_000, row: rowWith({ controller_id: OTHER, controller_claimed_at: srv(60, 120_000) }), authority: authorityFor(OTHER, srv(60, 120_000)) });
      await expect(strip(page)).toContainText("renewal age can't be checked");
      await page.evaluate("window.__h.setTimeMode('ok')");
      await page.evaluate("window.dispatchEvent(new Event('online'))"); // the page's own resume hook asks the clock to sample again
      await expect(strip(page)).toHaveAttribute("data-authority", "lapsed", { timeout: 25_000 });
      await page.close();
    }, 60_000);

    it("a malformed claim timestamp is 'unknown', never healthy", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: "garbage" }), authority: authorityFor(OTHER, "garbage") });
      await expect(strip(page)).toHaveAttribute("data-authority", "unknown");
      await expect(strip(page)).not.toContainText(/renewed|lapsed/);
      await page.close();
    }, 40_000);

    it("polls can be answered out of order: an older answer arriving late never replaces a newer one; a failed poll keeps the clock and recovery restores the name", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(6) }), authority: authorityFor(OTHER, ago(6)) });
      await expect(strip(page)).toContainText("Another operator has control");
      await page.evaluate("window.__h.authorityMode('queue')");
      const base = await h<number>(page, "(x)=>x.queuedAuthority()");
      // two interval polls end up in flight at once (the server is slow): wait for the 10 s timer twice
      await expect.poll(() => h<number>(page, "(x)=>x.queuedAuthority()"), { timeout: 30_000 }).toBeGreaterThanOrEqual(base + 2);
      const n = await h<number>(page, "(x)=>x.queuedAuthority()");
      const newer = authorityFor(OTHER, new Date().toISOString(), { holder: { name: "Newest Holder", bound: true } });
      const older = authorityFor(OTHER, new Date().toISOString(), { holder: { name: "Stale Answer", bound: true } });
      await page.evaluate(`window.__h.answerAuthority(${n - 1}, ${JSON.stringify(newer)})`); // the newest request answers first
      await expect(strip(page)).toContainText("Newest Holder has control");
      await page.evaluate(`window.__h.answerAuthority(${n - 2}, ${JSON.stringify(older)})`); // the older one arrives late
      await page.waitForTimeout(300);
      await expect(strip(page)).toContainText("Newest Holder has control");
      await expect(page.getByText("Stale Answer")).toHaveCount(0);
      // failed poll: the clock-based health stays, then recovery
      await page.evaluate("window.__h.authorityMode('auto'); window.__h.setAuthority(null)");
      await expect(strip(page)).toContainText(/renewed \d+s ago/);
      await page.evaluate(`window.__h.setAuthority(${JSON.stringify(authorityFor(OTHER, new Date().toISOString(), { holder: { name: "Back Again", bound: true } }))})`);
      await expect(strip(page)).toContainText("Back Again has control", { timeout: 20_000 }); // the next 10 s poll
      await page.close();
    }, 60_000);
  });

  describe("several unknown commands at once (Run)", () => {
    it("two lost commands show two banners; Check/dismiss on one leaves the other, and the unresolved count is exact", async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3)) });
      await page.getByRole("button", { name: /Next cue/ }).click();
      await expect.poll(async () => (await patches(page)).length).toBe(1);
      await page.evaluate("window.__h.reject(0)");
      await expect(page.locator("[data-unresolved-command]")).toHaveCount(1);
      await page.getByRole("button", { name: /Hold/ }).click();
      await expect.poll(async () => (await patches(page)).length).toBe(2);
      await page.evaluate("window.__h.reject(1)");
      const banners = page.locator("[data-unresolved-command]");
      await expect(banners).toHaveCount(2);
      await expect(banners.nth(0)).toContainText("Next may or may not have gone through.");
      await expect(banners.nth(1)).toContainText("Hold/Resume may or may not have gone through.");
      await banners.nth(0).getByRole("button", { name: "I've checked" }).click();
      await expect(banners).toHaveCount(1);
      await expect(banners.nth(0)).toContainText("Hold/Resume may or may not");
      expect(await patches(page)).toHaveLength(2); // nothing was resent
      await page.close();
    }, 40_000);
  });

  for (const size of [
    { width: 390, height: 844 },
    { width: 1024, height: 600 },
  ]) {
    it(`fits ${size.width}x${size.height}: strip, banner and the transport buttons stay in view with no sideways scroll`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ row: rowWith({ controller_id: OTHER, controller_claimed_at: ago(40) }), authority: authorityFor(OTHER, ago(40), { holder: { name: "Ravi Chandrasekharan-Iyer", bound: true } }) }, size);
      const noOverflow = () => page.evaluate("document.documentElement.scrollWidth <= window.innerWidth");
      expect(await noOverflow()).toBe(true);
      await expect(strip(page)).toContainText("renewal is late");
      for (const name of [/Next cue/, /Previous|Back/, /Hold/]) {
        const b = page.getByRole("button", { name }).first();
        await expect(b).toBeVisible();
        const box = (await b.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      }
      const s = (await strip(page).boundingBox())!;
      expect(s.x + s.width).toBeLessThanOrEqual(size.width);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `run-authority-other-${size.width}x${size.height}.png`) });
      }
      // an unresolved command banner on top of it still fits
      await page.evaluate(`window.__h.push({ controller_id: '${ME}', controller_claimed_at: '${new Date().toISOString()}' })`);
      await page.evaluate(`window.__h.setAuthority(${JSON.stringify(authorityFor(ME, new Date().toISOString()))})`);
      await page.getByRole("button", { name: /Next cue/ }).click();
      await expect.poll(async () => (await patches(page)).length).toBe(1);
      await page.evaluate("window.__h.reject(0)");
      await expect(page.locator("[data-unresolved-command]")).toBeVisible();
      expect(await noOverflow()).toBe(true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `run-authority-unresolved-${size.width}x${size.height}.png`) });
      await page.close();
    }, 40_000);
  }
});

describe("Run: cached authority metadata is bound to the exact current holder (R2/F2)", () => {
  const o = (cfg: Record<string, unknown>) => open(cfg as never);
  for (const mode of ["fail", "hang"] as const) {
    it(`holder changes Alice to Bob while the authority poll ${mode === "fail" ? "fails" : "hangs"}: Alice's name is never shown for Bob, not even for one frame`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await holder.holderChange(o, mode);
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

describe("Run: a refused retry keeps the original unknown outcome (R2/F1)", () => {
  it("applied-first/lost answer, then the retry is refused: the banner stays, says the retry was refused and the first result is unknown; no misleading toast; Check and dismiss still work", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { capabilities: { receipts: true } }) });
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
});
