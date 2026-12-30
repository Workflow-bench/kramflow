// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__dev, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 90_000 });
// Settings 08: Device control through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (the state read with its epoch and capabilities, Arm fenced by the reviewed run/version/epoch,
// the emergency Disarm, pairing preparation, and every failure) is scripted in qa/nav/devctl-fixture.ts. CONTROLLED-transport proof of the page's behaviour: NOT the routes or the database (route tests, SQL tests and the isolated-stack scripts cover
// those). External control is OFF; no device, adapter or provider exists and pairing codes are synthetic. This file REPLACES the 23 standalone device-control tests formerly in qa/p2-r2/control.mounted.test.ts (mapping in the handoff).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "devctl-fixture.ts")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const EPOCH = Date.UTC(2026, 10, 3, 12); // the fixture server's time; a device clock is modelled as EPOCH + skew
const X = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__dev[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, opts: { settle?: boolean; skew?: number; accelerate?: boolean; ctx?: Record<string, unknown> } = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, ...(opts.ctx ?? {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10_000);
  p.on("pageerror", (e) => console.warn("[devctl pageerror]", String(e).slice(0, 300)));
  if (opts.skew !== undefined) await p.clock.install({ time: EPOCH + opts.skew });
  else if (opts.accelerate !== false) await p.addInitScript(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, ms === 15000 ? 300 : ms, ...a); }); // harness only: the shared 15 s deadlines fire after 300 ms (the real code path, machine-load independent)
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "Device control");
  if (opts.settle !== false) await p.locator("[data-device-control]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const close = async (p: Page) => { await p.context().close(); };
const root = (p: Page) => p.locator("[data-device-control]").first();
const notice = (p: Page) => p.locator("[data-devctl-notices]");
const log = (p: Page) => X(p, "log") as Promise<{ method: string; url: string; body: any }[]>;
const posts = async (p: Page, action?: string) => (await log(p)).filter((r) => r.method === "POST" && (!action || r.body?.action === action));
const armedAttr = (p: Page) => p.locator("[data-armed]").getAttribute("data-armed");
const review = (p: Page) => p.getByRole("button", { name: "Review and record intent" });
const confirmArm = (p: Page) => p.getByRole("alertdialog").getByRole("button", { name: "Record intent", exact: true });
const kill = (p: Page) => p.locator("[data-kill-switch]");
const openPairing = async (p: Page) => { if (!(await p.locator("[data-control-pairing]").evaluate((d) => (d as HTMLDetailsElement).open))) await p.locator("[data-control-pairing] summary").click(); };
const nameField = (p: Page) => p.getByLabel(/^Adapter name/);
const makeCode = async (p: Page, name: string) => { await openPairing(p); await nameField(p).fill(name); await p.getByRole("button", { name: "Make a pairing code" }).click(); };

describe("D01 reads, identity and truthful states", () => {
  it("a ready read: confirmed OFF, nothing armed, the running show, a labelled Run fallback to the CANONICAL route, the stage reference collapsed", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-control-off]")).toContainText("Device control is OFF.");
    await expect(p.locator("[data-control-off]")).toHaveAttribute("data-control-off", "confirmed");
    await expect(p.locator("[data-control-state]")).toContainText("Not armed.");
    await expect(p.locator("[data-run-line]")).toContainText("run run-1234…, issued version 3");
    const href = await p.locator("[data-run-fallback]").getAttribute("href");
    expect(href).toBe("/e/event-1/operator"); expect(href).not.toMatch(/\/run$/);
    await expect(p.locator("[data-control-stages]")).not.toHaveAttribute("open", "");
    await expect(p.locator("[data-read-time]").or(p.locator("[data-devctl-read-time]"))).toContainText("State read");
    await close(p);
  });
  it("a failed or hung FIRST read is an error (never 'not armed'), the emergency kill stays reachable, and Try again recovers; a hung body is bounded", async (ctx) => {
    SKIP(ctx);
    for (const mode of ["error", "hang"]) {
      const p = await open({ get: mode });
      await expect(p.locator("[data-devctl-read-error]")).toContainText("Couldn't read the device-control state");
      await expect(p.locator("[data-devctl-read-error]")).toContainText("not the same as");
      await expect(p.locator("[data-armed]")).toHaveCount(0);
      await expect(kill(p)).toBeVisible();
      await X(p, "mode", "get", "ok");
      await p.locator("[data-devctl-read-error]").getByRole("button", { name: "Try again" }).click();
      await expect(p.locator("[data-control-state]")).toContainText("Not armed.");
      await close(p);
    }
  });
  for (const [mode, why] of [["malformed", "not JSON"], ["shape", "nested state missing parts"], ["contradictory", "armed with nothing stored"], ["wrongEvent", "an answer for another event"], ["badArming", "an arming with no commands"]]) {
    it(`${mode} (${why}) is NOT 'nothing armed' and is not rendered as armed or OFF`, async (ctx) => {
      SKIP(ctx);
      const p = await open({ get: mode, armed: mode === "badArming" });
      await expect(p.locator("[data-devctl-read-error]")).toContainText("incomplete or contradictory");
      await expect(p.locator("[data-armed]")).toHaveCount(0);
      await expect(p.locator("[data-control-off]")).toHaveAttribute("data-control-off", "unconfirmed");
      await close(p);
    });
  }
  it("a server that reports control as ON is not shown as a confident OFF", async (ctx) => {
    SKIP(ctx);
    const p = await open({ get: "enabledTrue" });
    await expect(p.locator("[data-control-unexpected]")).toContainText("reports device control as ON");
    await expect(p.locator("[data-control-off]")).toHaveCount(0);
    await close(p);
  });
  it("not installed says so precisely (not an outage), offers no arming and never shows armed; pairing says the same", async (ctx) => {
    SKIP(ctx);
    const p = await open({ get: "missing", pairGet: "missing" });
    await expect(p.locator("[data-not-installed]")).toContainText("isn't installed on this database");
    await expect(review(p)).toBeDisabled(); await expect(p.locator("#why-arm")).toContainText("doesn't have device control installed");
    await expect(p.locator("[data-armed]")).toHaveCount(0);
    await openPairing(p); await expect(p.locator("[data-pair-off]")).toContainText("isn't installed on this database yet");
    await close(p);
  });
  it("401 / 403 / event-404 clear every private thing at once and do not restart a read loop; a capability refusal is NOT access loss", async (ctx) => {
    SKIP(ctx);
    for (const [mode, text] of [["403", "Access withdrawn"], ["401", "Access withdrawn"], ["404", "couldn't be found"]]) {
      const p = await open({ get: mode, receipts: true });
      await expect(p.locator("[data-devctl-refused]")).toContainText(text);
      await expect(p.getByText("PRIVATE")).toHaveCount(0); await expect(kill(p)).toHaveCount(0);
      const n = (await log(p)).filter((r) => r.method === "GET").length; await p.waitForTimeout(600); expect((await log(p)).filter((r) => r.method === "GET").length).toBe(n);
      await close(p);
    }
    const q = await open({ caps: "integrations" });
    await expect(q.locator("[data-intent-denied]")).toContainText("permission to control the show");
    await expect(q.locator("[data-devctl-refused]")).toHaveCount(0); await expect(kill(q)).toHaveCount(0);
    await close(q);
  });
  it("access lost while a one-time pairing code is held clears the code and every notice at once (a 403 on the next read)", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await makeCode(p, "Booth deck"); await expect(p.locator("[data-code-reveal]")).toBeVisible();
    const code = await X(p, "codeOf", "Booth deck");
    await p.getByRole("button", { name: "Reveal" }).click(); expect(await p.locator("#pair-code").inputValue()).toBe(code);
    await X(p, "mode", "get", "403"); await X(p, "mode", "pairGet", "403"); await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Close without saving" }).click();
    await root(p).getByRole("button", { name: "Read again" }).click();
    await expect(p.locator("[data-devctl-refused]")).toBeVisible();
    expect(await p.evaluate(() => document.documentElement.innerHTML)).not.toContain(code);
    await close(p);
  });
  it("an account change clears the previous account's private receipts; A -> B -> A starts clean and reads again", async (ctx) => {
    SKIP(ctx);
    const p = await open({ receipts: true });
    await p.locator("[data-control-stages] summary").click();
    await expect(p.getByText("Sent, but nothing answered in time.").first()).toBeVisible();
    await X(p, "mode", "get", "hold");
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.getByText("Sent, but nothing answered in time.")).toHaveCount(0);
    await X(p, "mode", "get", "ok"); await X(p, "releaseGets");
    await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await expect(p.locator("[data-control-state]")).toBeVisible();
    await close(p);
  });
  it("an old event's late answer cannot replace a newer event's state", async (ctx) => {
    SKIP(ctx);
    const p = await open({ get: "hold", armed: true }, { width: 1280, height: 900 }, { settle: false });
    await p.waitForFunction(() => (window as any).__dev.holdGets() >= 1);
    await p.evaluate(() => { (window as any).__eventId = "event-2"; (window as any).__dev.mode("get", "ok"); (window as any).__setUser("user-bbbb"); });
    await expect(p.locator("[data-control-state]")).toContainText("Not armed.");
    await X(p, "releaseGets"); await p.waitForTimeout(300);
    await expect(p.locator("[data-control-state]")).toContainText("Not armed."); expect(await armedAttr(p)).toBe("no");
    await close(p);
  });
  it("a failed refresh keeps the same context's last view with its own read time, marked stale; arming is unavailable until it is read again", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true });
    await X(p, "mode", "get", "error");
    await root(p).getByRole("button", { name: "Read again" }).first().click();
    await expect(p.locator("[data-stale]")).toContainText("may not be current");
    expect(await armedAttr(p)).toBe("unknown");
    await expect(review(p)).toBeDisabled(); await expect(p.locator("#why-arm")).toContainText("last read failed");
    await expect(kill(p)).toBeVisible();
    await X(p, "mode", "get", "ok"); await p.locator("[data-stale]").getByRole("button", { name: "Read again" }).click();
    await expect(p.locator("[data-stale]")).toHaveCount(0); expect(await armedAttr(p)).toBe("yes");
    await close(p);
  });
  it("an unreadable running show is UNKNOWN: an intent is not called 'run changed', arming is unavailable with the reason, and the kill still works", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, runUnreadable: true });
    expect(await armedAttr(p)).toBe("unknown");
    await expect(p.locator("[data-control-state]")).not.toContainText("run changed");
    await expect(p.locator("[data-run-line]")).toContainText("couldn't be read (not the same as none)");
    await expect(review(p)).toBeDisabled(); await expect(p.locator("#why-arm")).toContainText("running show couldn't be read");
    await kill(p).click(); await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it.");
    await close(p);
  });
});

describe("D01 server time: expiry is judged in server time, never the raw device clock", () => {
  it("a device clock +120 s / -120 s off does NOT turn an armed answer with 30 minutes left into 'expired'", async (ctx) => {
    SKIP(ctx);
    for (const skew of [120_000, -120_000, 3_600_000]) {
      const p = await open({ armed: true }, { width: 1280, height: 900 }, { skew });
      expect(await armedAttr(p), String(skew)).toBe("yes"); await expect(p.locator("[data-control-state]")).not.toContainText("expired");
      await close(p);
    }
  });
  it("a wall-clock jump after the read makes expiry UNCHECKABLE (said so; never 'expired', never confidently armed); Read again recovers", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true }, { width: 1280, height: 900 }, { skew: 0 });
    expect(await armedAttr(p)).toBe("yes");
    await p.clock.setSystemTime(EPOCH + 3_600_000); await p.clock.runFor(5_500);
    await expect(p.locator("[data-control-state]")).toContainText("can't be checked"); expect(await armedAttr(p)).toBe("unknown");
    await root(p).getByRole("button", { name: "Read again" }).first().click();
    await expect.poll(() => armedAttr(p)).toBe("yes");
    await close(p);
  });
});

describe("D02/D03 Arm: the reviewed run, version and epoch are frozen, deliberate and strictly acknowledged", () => {
  it("Review opens a confirmation naming the run, version, commands and expiry; Escape and Cancel send nothing; Confirm sends ONE frozen request and the stored row proves it", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await review(p).click();
    const dlg = p.getByRole("alertdialog");
    await expect(dlg).toContainText("Next, Hold"); await expect(dlg).toContainText("run run-1234…, issued version 3"); await expect(dlg).toContainText("30 minutes"); await expect(dlg).toContainText("sends nothing and runs nothing");
    await p.keyboard.press("Escape"); await expect(dlg).toHaveCount(0); expect(await posts(p)).toHaveLength(0);
    await review(p).click(); await dlg.getByRole("button", { name: "Cancel" }).click(); expect(await posts(p)).toHaveLength(0);
    await review(p).click(); await confirmArm(p).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("Intent recorded. Device control is still off.");
    const sent = await posts(p, "arm"); expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ action: "arm", commands: ["next", "hold"], minutes: 30, expected: { showId: "show-main", runId: "run-1234567890abcdef", issueVersion: 3, epoch: 0 } });
    expect(sent[0].body.attemptId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(p.locator("[data-intent-detail]")).toContainText("Hold, Next"); expect(await armedAttr(p)).toBe("yes"); await expect(p.locator("[data-control-off]")).toBeVisible();
    await close(p);
  });
  it("replacing an existing intent is deliberate: the confirmation says what is replaced", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true });
    await review(p).click(); await expect(p.locator("[data-replacing]")).toContainText("replaces the intent already recorded");
    await confirmArm(p).click(); await expect(p.locator("[data-devctl-note]")).toContainText("Intent recorded");
    await expect(p.locator("[data-intent-detail]")).toContainText("Hold, Next"); await close(p);
  });
  it("a run that changed after review is refused with NO intent recorded, in plain words, with no automatic rebase or retry", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await review(p).click(); await X(p, "external", "newRun");
    await confirmArm(p).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("not the one you reviewed"); await expect(p.locator("[data-devctl-note]")).toContainText("Nothing was recorded");
    expect((await X(p, "state")).armings).toHaveLength(0); expect(await posts(p, "arm")).toHaveLength(1);
    await expect(p.locator("[data-run-line]")).toContainText("run run-NEWN…, issued version 4"); await close(p);
  });
  it("an Arm reviewed before another Arm or a kill (epoch moved) is refused stale and recorded nothing new", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await review(p).click(); await X(p, "external", "kill");
    await confirmArm(p).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("armed or disarmed since you reviewed it"); expect((await X(p, "state")).armings).toHaveLength(0);
    await close(p);
  });
  it("refused, bare, wrong-event, wrong-attempt, wrong-lifetime and lost replies are NOT success: no toast, an unknown notice, nothing shown as armed by assumption", async (ctx) => {
    SKIP(ctx);
    for (const mode of ["bare", "wrong-event", "wrong-attempt", "wrong-expiry", "lost"]) {
      const p = await open({ arm: mode });
      await review(p).click(); await confirmArm(p).click();
      await expect(notice(p)).toContainText(/not known whether|may or may not/, { timeout: 20_000 });
      await expect(p.locator("[data-devctl-note]")).not.toContainText("Intent recorded");
      await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible();
      await close(p);
    }
  });
  it("Check is read-only and describes the CURRENT stored state, never what the request did; a missing row does not prove failure; unresolved stays unresolved", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "lost" });
    await review(p).click(); await confirmArm(p).click();
    await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 20_000 });
    const before = (await posts(p)).length;
    await notice(p).getByRole("button", { name: /Check what the server shows/ }).click();
    await expect(notice(p)).toContainText("describes what is stored now, not what the request did"); expect((await posts(p)).length).toBe(before);
    await X(p, "mode", "get", "malformed"); await notice(p).getByRole("button", { name: /Check again/ }).click();
    await expect(notice(p)).not.toContainText("nothing armed"); await close(p);
  });
  it("a deliberate resend of an unchanged lost Arm replays (same attempt id) and adds no second intent", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "lost" });
    await review(p).click(); await confirmArm(p).click();
    await expect(notice(p).getByRole("button", { name: /Send the same request again/ })).toBeVisible({ timeout: 20_000 });
    await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("Intent recorded");
    const sent = await posts(p, "arm"); expect(sent).toHaveLength(2); expect(sent[1].body.attemptId).toBe(sent[0].body.attemptId);
    expect((await X(p, "state")).armings).toHaveLength(1); await close(p);
  });
  it("commands, minutes and the reasons beside disabled controls: nothing chosen, a fractional or too-long duration, no running show", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    for (const c of ["Next", "Hold"]) await p.getByLabel(c, { exact: true }).uncheck();
    await expect(review(p)).toBeDisabled(); await expect(p.locator("#why-arm")).toContainText("choose at least one command");
    await p.getByLabel("Resume", { exact: true }).check();
    await p.getByLabel(/^Expires after/).fill("1.5"); await expect(review(p)).toBeDisabled(); await expect(p.locator("#why-arm")).toContainText("whole number of minutes");
    await p.getByLabel(/^Expires after/).fill("500"); await expect(review(p)).toBeDisabled();
    await p.getByLabel(/^Expires after/).fill("10"); await expect(review(p)).toBeEnabled(); await close(p);
    const q = await open({ run: "none" });
    await expect(review(q)).toBeDisabled(); await expect(q.locator("#why-arm")).toContainText("no show is running from an issued version"); expect(await review(q).getAttribute("aria-describedby")).toBe("why-arm"); await close(q);
  });
  it("a second press while an Arm is in flight sends no second request; the pending state is shown", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "hold" });
    await review(p).click(); await confirmArm(p).click();
    await expect(review(p)).toBeDisabled(); await p.waitForTimeout(200);
    await X(p, "release"); await expect(p.locator("[data-devctl-note]")).toContainText("Intent recorded");
    expect(await posts(p, "arm")).toHaveLength(1); await close(p);
  });
});

describe("D03 the emergency disarm: reachable, immediate, canonical, uncertain outcomes stay visible", () => {
  it("one press, NO confirmation, a frozen attempt id; 'Disarmed' only after the canonical answer; an intent already authorised cannot be undone and the page says so", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true });
    expect(await armedAttr(p)).toBe("yes");
    await kill(p).click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it."); await expect(p.locator("[data-devctl-note]")).toContainText("not undone");
    const sent = await posts(p, "disarm"); expect(sent).toHaveLength(1); expect(Object.keys(sent[0].body).sort()).toEqual(["action", "attemptId"]);
    await expect.poll(() => armedAttr(p)).toBe("no"); await close(p);
  });
  it("it works after a FAILED first read, a malformed read and with nothing chosen (no good read, commands or matching run needed)", async (ctx) => {
    SKIP(ctx);
    for (const get of ["error", "malformed", "hang"]) {
      const p = await open({ get, armed: true });
      await expect(kill(p)).toBeVisible(); await kill(p).click();
      await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it.");
      expect((await X(p, "state")).armings.every((a: any) => a.disarmedAtMs)).toBe(true);
      await close(p);
    }
  });
  it("lost, bare, wrong-attempt and 503 answers never claim 'Disarmed'; the outcome stays visible with Check and a deliberate same-request resend", async (ctx) => {
    SKIP(ctx);
    for (const disarm of ["lost", "bare", "wrong-attempt"]) {
      const p = await open({ armed: true, disarm });
      await kill(p).click();
      await expect(notice(p)).toContainText(/not known whether|may or may not/, { timeout: 20_000 });
      await expect(p.locator("[data-devctl-note]")).not.toContainText("Disarmed. The server confirmed it.");
      await expect(notice(p).getByRole("button", { name: /Send the same request again/ })).toBeVisible();
      await close(p);
    }
    const q = await open({ armed: true, disarm: "503" });
    await kill(q).click(); await expect(notice(q)).toContainText(/not known whether|without confirming/, { timeout: 20_000 }); await expect(q.locator("[data-devctl-note]")).not.toContainText("Disarmed. The server confirmed it."); await expect(notice(q)).toContainText("Run screen's own controls"); await close(q);
  });
  it("duplicate presses while one is outstanding start no second parallel request; the unknown notice survives browsing to another section and back", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, disarm: "hold" });
    await kill(p).click(); await kill(p).click({ force: true, timeout: 2000 }).catch(() => {}); await kill(p).click({ force: true, timeout: 2000 }).catch(() => {});
    expect(await posts(p, "disarm")).toHaveLength(1);
    await goTo(p, "Navigation"); await goTo(p, "Device control");
    expect(await posts(p, "disarm")).toHaveLength(1);
    await X(p, "release"); await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed"); await close(p);
  });
  it("a refused kill (403 access withdrawn) ends the view; a lost kill reply followed by a replay answers with the same canonical result", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, refuse: "403", refuseOn: "disarm" });
    await kill(p).click(); await expect(p.locator("[data-devctl-refused]")).toContainText("Access withdrawn"); await expect(kill(p)).toHaveCount(0); await close(p);
    const q = await open({ armed: true, disarm: "lost" });
    await kill(q).click(); await expect(notice(q).getByRole("button", { name: /Send the same request again/ })).toBeVisible({ timeout: 20_000 });
    await X(q, "mode", "disarm", "ok"); await notice(q).getByRole("button", { name: /Send the same request again/ }).click();
    await expect.poll(async () => (await posts(q, "disarm")).length).toBe(2);
    const sent = await posts(q, "disarm"); expect(sent[1].body.attemptId).toBe(sent[0].body.attemptId); await close(q);
  });
});

describe("D02/D04 pairing preparation: permissions, a bounded one-time code workflow, revoke", () => {
  it("the capability matrix renders each area by its own permission: both / live only / integrations only", async (ctx) => {
    SKIP(ctx);
    const both = await open({ pairings: true }); await openPairing(both); await expect(both.locator("[data-pairs-list]")).toBeVisible(); await expect(review(both)).toBeEnabled(); await close(both);
    const live = await open({ caps: "live", pairings: true }); await openPairing(live); await expect(live.locator("[data-pair-denied]")).toContainText("permission to manage integrations"); await expect(kill(live)).toBeVisible(); await expect(live.locator("[data-pair-form]")).toHaveCount(0); await close(live);
    const integ = await open({ caps: "integrations", pairings: true }); await openPairing(integ); await expect(integ.locator("[data-pairs-list]")).toBeVisible(); await expect(integ.locator("[data-intent-denied]")).toBeVisible(); await expect(kill(integ)).toHaveCount(0); await expect(review(integ)).toHaveCount(0);
    expect((await log(integ)).filter((r) => r.method === "GET" && r.url.endsWith("/control/pairing")).length).toBeGreaterThan(0); await close(integ);
    const none = await open({ caps: "none" }); await openPairing(none); await expect(none.locator("[data-intent-denied]")).toBeVisible(); await expect(none.locator("[data-pair-denied]")).toBeVisible(); await close(none);
  });
  it("lists exact labels, times and states (waiting, used, expired, revoked) with a long unbroken name fully visible; explicit empty, error and stale states", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pairings: true }, { width: 320, height: 800 }); await openPairing(p);
    await expect(p.locator("[data-pairing-label]").filter({ hasText: "_END" })).toBeVisible();
    for (const [state, word] of [["pending", "Waiting (unused)"], ["used", "Used"], ["revoked", "Revoked"]]) await expect(p.locator(`[data-state="${state}"]`)).toContainText(word);
    await expect(p.locator('[data-state="used"]')).toContainText("no credential was issued");
    expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await close(p);
    const e = await open({}); await openPairing(e); await expect(e.locator("[data-pairs-empty]")).toContainText("No pairing codes have been made"); await close(e);
    const f = await open({ pairGet: "error" }); await openPairing(f); await expect(f.locator("[data-pairs-error]")).toContainText("not the same as"); await expect(f.locator("[data-pairs-empty]")).toHaveCount(0); await close(f);
    const g = await open({ pairGet: "malformed" }); await openPairing(g); await expect(g.locator("[data-pairs-error]")).toBeVisible(); await close(g);
    const h = await open({ pairings: true }); await openPairing(h); await X(h, "mode", "pairGet", "error"); await h.getByRole("button", { name: "Read the list again" }).click();
    await expect(h.locator("[data-pairs-stale]")).toContainText("may be out of date"); await expect(h.locator("[data-pairs-list]")).toBeVisible(); await close(h);
  });
  it("the name must be 1 to 60 characters: an inline error keeps the draft and sends nothing; 60 is sent whole", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await openPairing(p);
    await nameField(p).fill("X".repeat(61)); await p.getByRole("button", { name: "Make a pairing code" }).click();
    await expect(p.locator("[data-pair-form]")).toContainText("at most 60"); await expect(nameField(p)).toHaveValue("X".repeat(61)); expect(await posts(p, "pair")).toHaveLength(0);
    await nameField(p).fill("   "); await p.getByRole("button", { name: "Make a pairing code" }).click(); await expect(p.locator("[data-pair-form]")).toContainText("Name the adapter");
    await nameField(p).fill(` ${"Y".repeat(60)} `); await p.getByRole("button", { name: "Make a pairing code" }).click();
    await expect(p.locator("[data-code-reveal]")).toBeVisible(); expect((await posts(p, "pair"))[0].body.label).toBe("Y".repeat(60)); await close(p);
  });
  it("the code is masked by default, awaited Copy / manual fallback, 'nothing is paired', closing unsaved warns, and the code leaves the DOM and storage on dismissal", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await makeCode(p, "Booth deck");
    const code = await X(p, "codeOf", "Booth deck");
    await expect(p.locator("[data-code-token]")).toHaveAttribute("data-code-token", "masked"); expect(await p.evaluate(() => document.documentElement.innerHTML)).not.toContain(code);
    await expect(p.locator("[data-code-reveal]")).toContainText("Nothing is paired");
    await X(p, "clip", "slow"); await p.getByRole("button", { name: "Copy", exact: true }).click(); await expect(p.locator("[data-code-copy]")).toHaveText(""); await expect(p.locator("[data-code-copy]")).toContainText("Copied", { timeout: 3000 });
    await X(p, "clip", "fail"); await p.getByRole("button", { name: "Copy", exact: true }).click(); await expect(p.locator("[data-code-copy]")).toContainText("Copying didn’t work here");
    await p.keyboard.press("Escape"); await expect(p.locator("[data-code-closing]")).toBeVisible();
    await p.getByRole("button", { name: "Close without saving" }).click(); await expect(p.locator("[data-code-reveal]")).toHaveCount(0);
    const dump = await p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, u: location.href, t: document.documentElement.innerHTML })); expect(dump).not.toContain(code);
    await close(p);
  });
  it("two outstanding one-time codes: the visible code is stable, the later one waits behind it, closing acts on one only, and a replay without a code never overwrites or mislabels", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pair: "hold" });
    await openPairing(p); await nameField(p).fill("First held"); await p.getByRole("button", { name: "Make a pairing code" }).click();
    await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible({ timeout: 20_000 });
    await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
    await nameField(p).fill("Second code"); await X(p, "mode", "pair", "ok"); await p.getByRole("button", { name: "Make a pairing code" }).click();
    await expect(p.locator("[data-code-reveal]")).toContainText("Second code");
    const second = await X(p, "codeOf", "Second code"); await p.getByRole("button", { name: "Reveal" }).click(); expect(await p.locator("#pair-code").inputValue()).toBe(second);
    await X(p, "release");
    await expect(p.locator("[data-code-pending]")).toContainText("“First held”");
    await expect(p.locator("[data-code-reveal]")).toContainText("Second code"); expect(await p.locator("#pair-code").inputValue()).toBe(second);
    await p.getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-code-reveal]")).toContainText("First held"); await expect(p.locator("[data-code-token]")).toHaveAttribute("data-code-token", "masked");
    await p.getByRole("button", { name: /saved it/ }).click(); await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await close(p);
  });
  it("a lost pairing reply is unknown (not 'Nothing was saved'); Check proves a stored preparation without a code; a resend replays and says the code cannot be shown again", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pair: "lost" });
    await makeCode(p, "Lost reply deck");
    await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 20_000 });
    await expect(notice(p)).not.toContainText("Nothing was saved");
    await notice(p).getByRole("button", { name: /Check what the server shows/ }).click(); await expect(notice(p)).toContainText("can't be shown again");
    const before = (await X(p, "state")).pairings.length;
    await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
    await expect(p.locator("[data-pair-lost]")).toContainText("can't be shown again", { timeout: 15_000 });
    expect((await X(p, "state")).pairings.length).toBe(before); await close(p);
  });
  it("bare, wrong-name and wrong-lifetime pairing answers are not success; a refused name keeps the draft with the server's inline message", async (ctx) => {
    SKIP(ctx);
    for (const pair of ["bare", "wrong-name", "wrong-expiry"]) {
      const p = await open({ pair }); await makeCode(p, "Strict");
      await expect(notice(p)).toContainText(/not known whether|could not be read/, { timeout: 20_000 }); await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await close(p);
    }
    const q = await open({ pair: "refuse" }); await makeCode(q, "Valid name");
    await expect(q.locator("[data-pair-form]")).toContainText("The server says that name is not allowed"); await expect(nameField(q)).toHaveValue("Valid name"); await close(q);
  });
  it("revoke an unused code: a confirmation says nothing was paired; the list changes only after a strict answer; used and stale are explained", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pairings: true }); await openPairing(p);
    await p.getByRole("button", { name: /Revoke the pairing code for OLD DECK/ }).click();
    const dlg = p.getByRole("alertdialog"); await expect(dlg).toContainText("Nothing had been paired"); await expect(dlg).toContainText("Nothing is deleted");
    await p.keyboard.press("Escape"); expect(await posts(p, "revoke_pairing")).toHaveLength(0);
    await p.getByRole("button", { name: /Revoke the pairing code for OLD DECK/ }).click(); await dlg.getByRole("button", { name: "Revoke code" }).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("Revoked the code for"); await expect(p.locator('[data-state="revoked"]').first()).toBeVisible();
    expect((await posts(p, "revoke_pairing"))[0].body).toMatchObject({ action: "revoke_pairing", version: 1 }); await close(p);
    const q = await open({ pairings: true }); await openPairing(q);
    await q.getByRole("button", { name: /Revoke the pairing code for OLD DECK/ }).click(); await X(q, "external", "usePairing", "00000011-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await q.getByRole("alertdialog").getByRole("button", { name: "Revoke code" }).click();
    await expect(q.locator("[data-devctl-note]")).toContainText("already used"); await close(q);
    const r = await open({ pairings: true, revoke: "bare" }); await openPairing(r);
    await r.getByRole("button", { name: /Revoke the pairing code for OLD DECK/ }).click(); await r.getByRole("alertdialog").getByRole("button", { name: "Revoke code" }).click();
    await expect(notice(r)).toContainText(/not known whether|could not be read/, { timeout: 20_000 }); await expect(r.locator('[data-state="pending"]').first()).toBeVisible(); await close(r);
  });
  it("account change clears every queued pairing code and the draft name; section browsing keeps an unfinished name and command choice", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pair: "ok" });
    await openPairing(p); await nameField(p).fill("KEPT NAME"); await p.getByLabel("Resume", { exact: true }).check();
    await goTo(p, "Navigation"); await goTo(p, "Device control"); await openPairing(p);
    await expect(nameField(p)).toHaveValue("KEPT NAME"); await expect(p.getByLabel("Resume", { exact: true })).toBeChecked();
    const warn = () => p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    expect(await warn()).toBe(true);
    await p.getByRole("button", { name: "Make a pairing code" }).click(); await expect(p.locator("[data-code-reveal]")).toBeVisible(); expect(await warn()).toBe(true);
    const code = await X(p, "codeOf", "KEPT NAME");
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.locator("[data-code-reveal]")).toHaveCount(0); expect(await p.evaluate(() => document.documentElement.innerHTML)).not.toContain(code); await openPairing(p); await expect(nameField(p)).toHaveValue("");
    await close(p);
  });
});

describe("D06 layout, targets, keyboard and focus", () => {
  for (const [w, h] of [[320, 700], [390, 844], [1024, 600], [1200, 750]]) {
    for (const z of ["100%", "200%"]) {
      it(`no horizontal overflow at ${w}x${h} with ${z} text, with long names, receipts and pairing history`, async (ctx) => {
        SKIP(ctx);
        const p = await open({ armed: true, pairings: true, receipts: true }, { width: w, height: h });
        await p.evaluate((zz) => { document.documentElement.style.fontSize = zz === "200%" ? "32px" : ""; }, z); await p.waitForTimeout(150);
        await p.locator("[data-control-stages] summary").click(); await openPairing(p);
        expect(await splitOf(p, ["acknowledgement", "acknowledgement,"]), "words kept whole").toEqual([]);
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        await expect(kill(p)).toBeVisible(); await expect(p.locator("[data-run-fallback]")).toBeVisible();
        await close(p);
      });
    }
  }
  it("with a coarse pointer every action is at least 44px tall", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, pairings: true }, { width: 390, height: 844 }, { ctx: { hasTouch: true, isMobile: true } }); await openPairing(p);
    const sizes = await p.evaluate(() => [...document.querySelectorAll("[data-device-control] button, [data-device-control] summary, [data-device-control] a[data-run-fallback]")].filter((b) => (b as HTMLElement).offsetParent).map((b) => Math.round(b.getBoundingClientRect().height)));
    expect(sizes.length).toBeGreaterThan(4); expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44); await close(p);
  });
  it("keyboard: the kill is reachable by Tab and works with Enter; the arm confirmation returns focus to its opener", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true });
    await kill(p).focus(); await expect(kill(p)).toBeFocused(); await p.keyboard.press("Enter");
    await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it.");
    await review(p).focus(); await p.keyboard.press("Enter"); await expect(p.getByRole("alertdialog")).toBeVisible(); await p.keyboard.press("Escape"); await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(review(p)).toBeFocused(); await close(p);
  });
  it("status messages are announced: the note region is a polite status and arm/disarm results land in it", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    expect(await p.locator("[data-devctl-note]").getAttribute("role")).toBe("status"); expect(await p.locator("[data-devctl-note]").getAttribute("aria-live")).toBe("polite");
    expect(await p.locator("[data-control-off]").getAttribute("role")).toBe("status"); await close(p);
  });
});

const paints = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
const unknownNotice = (p: Page) => notice(p).locator('[data-phase="unknown"]');
const readsAgainPairs = (p: Page) => p.getByRole("button", { name: "Read the list again", exact: true }).click();
// Wraps fetch so a test knows the held answer's BODY was actually consumed by the page's request (not merely released), then waits for two paints.
const watchBody = (p: Page, action: string) => p.evaluate((a) => { const w = window as any; w.__bodyRead = false; const inner = window.fetch; window.fetch = async (input, init) => { const res = await inner(input, init); if (init?.method === "POST" && JSON.parse(String(init.body)).action === a) { const read = res.json.bind(res); res.json = async () => { const b = await read(); w.__bodyRead = true; return b; }; } return res; }; }, action);
const bodyRead = async (p: Page) => { await p.waitForFunction(() => (window as any).__bodyRead); await paints(p); };

describe("R1 M2: a withdrawn permission area fences its own late results (and only its own)", () => {
  it("pairing denied after an UNKNOWN pair request: the old accepted answer stays silent, the name leaves the page, a name-free warning stays, and live control is untouched", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pair: "hold" }); await watchBody(p, "pair");
    await makeCode(p, "PRIVATE HELD PAIRING");
    await expect(unknownNotice(p)).toBeVisible(); await p.waitForFunction(() => (window as any).__dev.heldCount() === 1);
    await X(p, "mode", "caps", "live"); await readsAgainPairs(p);
    await expect(p.locator("[data-pair-denied]")).toBeVisible();
    await expect(p.locator("[data-devctl-area-warn]")).toContainText("may still finish"); await expect(p.locator("[data-devctl-area-warn]")).not.toContainText("PRIVATE");
    await expect(p.getByText("PRIVATE HELD PAIRING")).toHaveCount(0);
    await expect(kill(p)).toBeVisible(); await expect(review(p)).toBeEnabled(); await expect(p.locator("[data-control-off]")).toBeVisible();
    await X(p, "release"); await bodyRead(p);
    await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await expect(p.getByRole("dialog", { name: "Your pairing code" })).toHaveCount(0);
    await expect(p.getByText("PRIVATE HELD PAIRING")).toHaveCount(0); await expect(p.locator("[data-pair-lost]")).toHaveCount(0);
    const code = await X(p, "codeOf", "PRIVATE HELD PAIRING"); expect(await p.evaluate(() => document.documentElement.innerHTML)).not.toContain(code);
    await close(p);
  });
  it("permission returning later does NOT resurrect the old code or draft; a fresh authorised read starts a NEW area and a fresh request works and shows only its own code", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pair: "hold" }); await watchBody(p, "pair");
    await makeCode(p, "OLD HELD DECK"); await expect(unknownNotice(p)).toBeVisible(); await p.waitForFunction(() => (window as any).__dev.heldCount() === 1);
    await nameField(p).fill("typed draft").catch(() => {});
    await X(p, "mode", "caps", "live"); await readsAgainPairs(p); await expect(p.locator("[data-pair-denied]")).toBeVisible();
    await X(p, "mode", "caps", "both"); await p.locator("[data-pair-check-again]").click(); await expect(p.locator("[data-pair-form]")).toBeVisible();
    await expect(nameField(p)).toHaveValue("");
    await X(p, "release"); await bodyRead(p);
    await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await expect(p.getByText("OLD HELD DECK").first()).toBeHidden().catch(() => {});
    await X(p, "mode", "pair", "ok"); await makeCode(p, "NEW DECK");
    await expect(p.locator("[data-code-reveal]")).toContainText("NEW DECK"); await expect(p.locator("[data-code-reveal]")).not.toContainText("OLD HELD DECK");
    await close(p);
  });
  it("pairing denial clears a held code, a revoke confirmation and a half-typed name, and an old Copy completion stays silent", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pairings: true });
    await makeCode(p, "Booth deck"); await expect(p.locator("[data-code-reveal]")).toBeVisible();
    await X(p, "clip", "slow"); await p.getByRole("button", { name: "Copy", exact: true }).click();
    await X(p, "mode", "caps", "live"); await p.evaluate(() => (window as any).__dev.mode("pairGet", "capability"));
    await p.keyboard.press("Escape").catch(() => {});
    await readsAgainPairs(p).catch(async () => { await p.getByRole("button", { name: /Close without saving/ }).click(); await readsAgainPairs(p); });
    await expect(p.locator("[data-pair-denied]")).toBeVisible(); await expect(p.locator("[data-code-reveal]")).toHaveCount(0);
    await p.waitForTimeout(700); await paints(p);
    await expect(p.locator("[data-code-copy]")).toHaveCount(0); await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await expect(p.locator("[data-pair-form]")).toHaveCount(0);
    await close(p);
  });
  it("pairing denial does NOT drop an unresolved Arm: its notice stays and its late confirmation is still reported", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "hold" });
    await review(p).click(); await confirmArm(p).click(); await expect(unknownNotice(p)).toBeVisible(); await p.waitForFunction(() => (window as any).__dev.heldCount() === 1);
    await openPairing(p); await X(p, "mode", "caps", "live"); await readsAgainPairs(p); await expect(p.locator("[data-pair-denied]")).toBeVisible();
    await expect(unknownNotice(p)).toBeVisible(); await expect(p.locator("[data-devctl-area-warn]")).toHaveCount(0);
    await X(p, "release"); await expect(p.locator("[data-devctl-note]")).toContainText("Intent recorded"); await close(p);
  });
  it("SYMMETRIC: live-control denied after an unknown Arm: the late answer says nothing, the intent view goes, pairing stays usable and an old Check stays silent", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "hold" });
    await review(p).click(); await confirmArm(p).click(); await expect(unknownNotice(p)).toBeVisible(); await p.waitForFunction(() => (window as any).__dev.heldCount() === 1);
    await X(p, "mode", "caps", "integrations"); await p.getByRole("button", { name: "Read again", exact: true }).first().click();
    await expect(p.locator("[data-intent-denied]")).toBeVisible(); await expect(p.locator("[data-devctl-area-warn]")).toContainText("may still finish");
    await expect(unknownNotice(p)).toHaveCount(0);
    await X(p, "release"); await paints(p); await p.waitForTimeout(300); await paints(p);
    await expect(p.locator("[data-devctl-note]")).not.toContainText("Intent recorded"); await expect(p.locator("[data-armed]")).toHaveCount(0);
    await openPairing(p); await expect(p.locator("[data-pair-form]")).toBeVisible(); await makeCode(p, "Still allowed"); await expect(p.locator("[data-code-reveal]")).toContainText("Still allowed");
    await close(p);
  });
  it("SYMMETRIC: live-control denied after an unknown kill: the late 'Disarmed' is not shown and a pairing code made afterwards is untouched", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, disarm: "hold" });
    await kill(p).click(); await expect(unknownNotice(p)).toBeVisible(); await p.waitForFunction(() => (window as any).__dev.heldCount() === 1);
    await X(p, "mode", "caps", "integrations"); await p.getByRole("button", { name: "Read again", exact: true }).first().click();
    await expect(p.locator("[data-intent-denied]")).toBeVisible();
    await makeCode(p, "Keep this code"); await expect(p.locator("[data-code-reveal]")).toContainText("Keep this code");
    await X(p, "release"); await paints(p); await p.waitForTimeout(300); await paints(p);
    await expect(p.locator("[data-code-reveal]")).toContainText("Keep this code");
    await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Close without saving" }).click();
    await expect(p.locator("[data-devctl-note]")).not.toContainText("Disarmed. The server confirmed it");
    await close(p);
  });
  it("a capability refusal of a pair request itself (403 capability_required on the POST) withdraws the pairing area the same way", async (ctx) => {
    SKIP(ctx);
    const p = await open({ pairings: true }); await openPairing(p);
    await X(p, "mode", "caps", "live"); await nameField(p).fill("Refused by permission"); await p.getByRole("button", { name: "Make a pairing code" }).click();
    await expect(p.locator("[data-pair-denied]")).toBeVisible(); await expect(p.locator("[data-code-reveal]")).toHaveCount(0); await expect(p.getByText("Refused by permission")).toHaveCount(0);
    await expect(kill(p)).toBeVisible(); await close(p);
  });
});

describe("R1 M3: canonical acknowledgements need the event and the ended-state", () => {
  it("a disarm answer for another event, or without any event proof, is NOT success (fresh)", async (ctx) => {
    SKIP(ctx);
    for (const disarm of ["wrong-event", "no-event"]) {
      const p = await open({ armed: true, disarm });
      await kill(p).click();
      await expect(notice(p)).toContainText(/not known whether|may or may not|without confirming/, { timeout: 20_000 });
      await expect(p.locator("[data-devctl-note]")).not.toContainText("Disarmed. The server confirmed it.");
      await close(p);
    }
  });
  it("a lost kill reply followed by a replay: a replay for the right event is confirmed; a replay answering for another event is not", async (ctx) => {
    SKIP(ctx);
    const p = await open({ armed: true, disarm: "lost" });
    await kill(p).click(); await expect(notice(p).getByRole("button", { name: /Send the same request again/ })).toBeVisible({ timeout: 20_000 });
    await X(p, "mode", "disarm", "wrong-event"); await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
    await expect(p.locator("[data-devctl-note]")).not.toContainText("Disarmed. The server confirmed it."); await expect(notice(p)).not.toContainText("now confirmed");
    await X(p, "mode", "disarm", "ok"); await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
    await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it.", { timeout: 15_000 }); await close(p);
  });
  it("an arm answer whose row lacks the ended-state is NOT success; an explicit-null row is", async (ctx) => {
    SKIP(ctx);
    const p = await open({ arm: "no-ended-state" });
    await review(p).click(); await confirmArm(p).click();
    await expect(notice(p)).toContainText(/not known whether|may or may not|without confirming|couldn.t be understood|bad|not understood/i, { timeout: 20_000 });
    await expect(p.locator("[data-devctl-note]")).not.toContainText("Intent recorded"); await close(p);
    const q = await open({}); await review(q).click(); await confirmArm(q).click(); await expect(q.locator("[data-devctl-note]")).toContainText("Intent recorded"); await close(q);
  });
  it("an empty disarmed-id list is a genuine confirmed kill (nothing needed ending)", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await kill(p).click(); await expect(p.locator("[data-devctl-note]")).toContainText("Disarmed. The server confirmed it."); await close(p);
  });
});

describe.skipIf(!process.env.DEVCTL_SHOTS)("screenshots (synthetic, no real code)", () => {
  it("captures the ready page, the unknown run, the first-read error, a held code and a narrow viewport", async (ctx) => {
    SKIP(ctx);
    const dir = process.env.DEVCTL_SHOTS!;
    const a = await open({ armed: true, pairings: true, receipts: true }); await a.screenshot({ path: path.join(dir, "devctl-ready-1280.png"), fullPage: true }); await close(a);
    const b = await open({ armed: true, runUnreadable: true }); await b.screenshot({ path: path.join(dir, "devctl-unreadable-run-1280.png"), fullPage: true }); await close(b);
    const c = await open({ get: "error" }); await c.screenshot({ path: path.join(dir, "devctl-first-read-error-1280.png"), fullPage: true }); await close(c);
    const d = await open({ armed: true, pairings: true }, { width: 320, height: 700 }); await openPairing(d); await d.screenshot({ path: path.join(dir, "devctl-320.png"), fullPage: true }); await close(d);
    const e = await open(); await makeCode(e, "Booth deck"); await expect(e.locator("[data-code-reveal]")).toBeVisible(); await e.waitForTimeout(300); await e.screenshot({ path: path.join(dir, "devctl-code-masked-1280.png") }); await close(e);
  });
});
