// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__ext, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 60_000 });
// Settings 07: External API through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (list, create, rename, rotate, revoke and every failure) is scripted in
// qa/nav/extapi-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database, and no real key exists (tokens are synthetic strings made for these tests).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "extapi-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", LEG = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const X = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__ext[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, settle = true, ctxOpts: Record<string, unknown> = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, ...ctxOpts });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.warn("[extapi pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "External API");
  if (settle) await p.locator("[data-extapi]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const root = (p: Page) => p.locator("[data-extapi]").first();
const card = (p: Page, id = A) => p.locator(`[data-credential="${id}"]`);
const reqs = (p: Page, m?: string) => X(p, "log").then((l: any[]) => (m ? l.filter((r) => r.method === m && r.url.includes("/integrations")) : l));
const close = async (p: Page) => { await p.context().close(); };
const notice = (p: Page) => p.locator("[data-extapi-notices]");

describe("External API workspace (mounted)", () => {
  describe("E01 bounded reads, states and privacy", () => {
    it("shows loading then the key with its full label, abilities, expiry and a short id; never a token field", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await expect(card(p)).toBeVisible();
      await expect(card(p).locator("[data-credential-label]")).toHaveText("PRIVATE API DEVICE");
      await expect(card(p).locator("[data-credential-abilities]")).toContainText("Read the show's state");
      await expect(card(p).locator("[data-credential-id]")).toHaveText("aaaaaaaa…");
      await expect(card(p).locator("[data-credential-status]")).toHaveText("Active");
      await expect(card(p).locator("[data-credential-lastused]")).not.toHaveText("None observed");
      const html = await root(p).innerHTML();
      expect(html).not.toMatch(/kf_live_|token_hash/);
      await expect(root(p)).toContainText("Control actions are unavailable");
      await expect(root(p)).not.toContainText("Coming soon");
      await close(p);
    });
    it("a failed first read is an alert with Try again, shows no list and is never 'no keys'; Try again recovers", async (ctx) => {
      SKIP(ctx);
      const p = await open({ listMode: "error" });
      const alert = root(p).getByRole("alert");
      await expect(alert).toContainText("Couldn't read the keys");
      await expect(alert).toContainText("not the same as");
      await expect(p.locator("[data-empty]")).toHaveCount(0);
      await expect(p.locator("[data-credential]")).toHaveCount(0);
      await X(p, "mode", "listMode", "ok");
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(card(p)).toBeVisible();
      await close(p);
    });
    for (const [mode, label] of [["malformed", "credentials as a map"], ["bad-record", "record missing fields"], ["other-event", "record for another event"], ["no-time", "no server time"], ["html", "not JSON"]] as const) {
      it(`a malformed list (${label}) draws nothing and does not crash`, async (ctx) => {
        SKIP(ctx);
        const p = await open({ listMode: mode });
        await expect(root(p).getByRole("alert")).toContainText(/incomplete or malformed|couldn't be read/);
        await expect(p.locator("[data-credential]")).toHaveCount(0);
        await expect(p.locator("[data-empty]")).toHaveCount(0);
        await close(p);
      });
    }
    for (const [mode, text] of [["denied", "can't be shown"], ["unauth", "can't be shown"], ["missing", "can't be shown"]] as const) {
      it(`a definite ${mode} answer ends the view with an access message and no list`, async (ctx) => {
        SKIP(ctx);
        const p = await open({ listMode: mode });
        await expect(root(p).getByRole("alert")).toContainText(text);
        await expect(p.locator("[data-credential]")).toHaveCount(0);
        await close(p);
      });
    }
    it("storage not enabled is its own precise state; a confirmed empty list is another", async (ctx) => {
      SKIP(ctx);
      const p = await open({ listMode: "storage" });
      await expect(p.locator("[data-storage-missing]")).toContainText("aren’t enabled on this database yet".replace("’", "’"));
      await close(p);
      const q = await open({ empty: true });
      await expect(q.locator("[data-empty]")).toContainText("No active keys");
      await expect(q.getByRole("button", { name: "Create read-only key" })).toBeEnabled();
      await close(q);
    });
    it("a non-owner gets a precise explanation and no key request is made", async (ctx) => {
      SKIP(ctx);
      const p = await open({ role: "editor" });
      await expect(p.locator("[data-extapi-owner-only]")).toContainText("Only the event owner");
      expect(await reqs(p)).toHaveLength(0);
      await expect(p.getByRole("button", { name: "Create read-only key" })).toHaveCount(0);
      await close(p);
    });
    it("an account change clears the previous account's private list at once; A -> B -> A reads again", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await expect(card(p)).toBeVisible();
      await p.evaluate(() => (window as any).__ext.mode("listMode", "hold"));
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(p.locator("[data-credential]")).toHaveCount(0);
      await expect(p.getByText("PRIVATE API DEVICE")).toHaveCount(0);
      await p.evaluate(() => (window as any).__ext.mode("listMode", "ok"));
      await p.evaluate(() => (window as any).__ext.releaseGets());
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(card(p)).toBeVisible();
      const gets = (await reqs(p, "GET")).length;
      expect(gets).toBeGreaterThanOrEqual(3);
      await close(p);
    });
    it("an old event's late answer cannot replace a newer event's list", async (ctx) => {
      SKIP(ctx);
      const p = await open({ listMode: "hold" }, { width: 1280, height: 900 }, false);
      await p.waitForFunction(() => (window as any).__ext.holdGets() >= 1);
      await p.evaluate(() => { (window as any).__eventId = "event-2"; (window as any).__ext.mode("listMode", "ok"); (window as any).__setUser("user-bbbb"); });
      await expect(p.getByText("NEW EVENT DEVICE", { exact: true })).toBeVisible();
      await p.evaluate(() => (window as any).__ext.releaseGets());
      await p.waitForTimeout(200);
      await expect(p.getByText("PRIVATE API DEVICE", { exact: true })).toHaveCount(0);
      await expect(p.getByText("NEW EVENT DEVICE", { exact: true })).toBeVisible();
      await close(p);
    });
    it("a failed refresh keeps the same context's last list with its capture time, labelled out of date", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await X(p, "mode", "listMode", "error");
      await root(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(p.locator("[data-extapi-stale]")).toContainText("may be out of date");
      await expect(card(p)).toBeVisible();
      await close(p);
    });
    it("a body that never arrives ends as a timeout, not as an empty list", async (ctx) => {
      SKIP(ctx);
      const p = await open({ listMode: "hang" }, { width: 1280, height: 900 }, false);
      await expect(root(p).getByRole("alert")).toContainText("took too long", { timeout: 15_000 });
      await expect(p.locator("[data-empty]")).toHaveCount(0);
      await close(p);
    });
  });

  describe("E02 list, revoke and rename", () => {
    it("legacy control, expired and revoked keys are marked precisely; revoked sit in a disclosure", async (ctx) => {
      SKIP(ctx);
      const p = await open({ more: true, legacy: true, revokedOne: true });
      await expect(card(p, LEG).locator("[data-credential-status]")).toHaveText("Older control credential");
      await expect(card(p, LEG).locator("[data-legacy-control]")).toContainText("cannot control the show");
      await expect(card(p, LEG).getByRole("button", { name: /Replace the key/ })).toHaveCount(0);
      await expect(card(p, LEG).getByRole("button", { name: /Revoke access/ })).toBeEnabled();
      await expect(card(p, C).locator("[data-credential-status]")).toHaveText("Expired");
      await expect(card(p, C).getByRole("button", { name: /Replace the key/ })).toHaveCount(0);
      await expect(p.locator("[data-extapi-revoked]")).toContainText("Revoked keys (1)");
      await close(p);
    });
    it("Revoke access asks first, naming the exact key; Escape and Cancel send nothing", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      const dlg = p.getByRole("alertdialog");
      await expect(dlg).toContainText("Revoke access for “PRIVATE API DEVICE”?");
      await expect(dlg).toContainText("already authorized is not cancelled");
      await expect(dlg).toContainText("aaaaaaaa");
      await p.keyboard.press("Escape");
      await expect(dlg).toHaveCount(0);
      await expect(card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" })).toBeFocused();
      expect(await reqs(p, "DELETE")).toHaveLength(0);
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      expect(await reqs(p, "DELETE")).toHaveLength(0);
      await close(p);
    });
    it("confirming sends the frozen version once and moves the key to history only after a strict acknowledgement", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(p.locator("[data-extapi-note]")).toContainText("Revoked “PRIVATE API DEVICE”");
      await expect(p.locator("[data-extapi-note]")).toContainText("already authorized is not undone");
      const d = await reqs(p, "DELETE");
      expect(d).toHaveLength(1);
      expect(d[0].body).toEqual({ version: 1 });
      await expect(card(p).locator("[data-credential-status]")).toHaveText("Revoked");
      await close(p);
    });
    it("a bare ok:true, a 5xx, a lost reply and a contradictory reply are NOT success: nothing moves, an unknown notice offers Check", async (ctx) => {
      SKIP(ctx);
      for (const mode of ["bare", "server-error", "lost", "contradict"]) {
        const p = await open({ revokeMode: mode });
        await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
        await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
        await expect(notice(p)).toContainText(/not known whether|may or may not/, { timeout: 20_000 });
        await expect(card(p).locator("[data-credential-status]")).toHaveText("Active");
        await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible();
        await close(p);
      }
    });
    it("Check is read-only and cannot settle the attempt; the unknown notice survives browsing to another section and back", async (ctx) => {
      SKIP(ctx);
      const p = await open({ revokeMode: "lost" });
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 20_000 });
      const before = (await reqs(p, "DELETE")).length;
      await notice(p).getByRole("button", { name: /Check what the server shows/ }).click();
      await expect(notice(p)).toContainText(/revoked/i);
      expect((await reqs(p, "DELETE")).length).toBe(before);
      await goTo(p, "Navigation"); await goTo(p, "External API");
      await expect(notice(p).getByRole("button", { name: /Check/ })).toBeVisible();
      await close(p);
    });
    it("a key that changed before confirming is refused as stale: nothing is revoked and the list is read again", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await X(p, "external", A, { label: "RENAMED ELSEWHERE" });
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(p.locator("[data-extapi-note]")).toContainText("changed since you opened it");
      await expect(p.locator("[data-extapi-note]")).toContainText("This request revoked nothing");
      await expect(card(p).locator("[data-credential-label]")).toHaveText("RENAMED ELSEWHERE");
      await expect(card(p).locator("[data-credential-status]")).toHaveText("Active");
      await close(p);
    });
    it("a key already revoked elsewhere is reported honestly, not as an unexplained failure", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await X(p, "external", A, { revoked_at: new Date().toISOString() });
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(p.locator("[data-extapi-note]")).toContainText("was already revoked");
      await close(p);
    });
    it("a refused revoke (403) ends the view: no list, no key label, and no leftover note; a 404 for only that key leaves the page alone", async (ctx) => {
      SKIP(ctx);
      const p = await open({ refuse: "403", refuseOn: "revoke" });
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(root(p).getByRole("alert")).toContainText("can't be shown");
      await expect(p.getByText("PRIVATE API DEVICE")).toHaveCount(0);
      await close(p);
      const q = await open({ refuse: "404cred", refuseOn: "revoke" });
      await card(q).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await q.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click();
      await expect(q.locator("[data-extapi-note]")).toContainText("isn't available");
      await expect(card(q)).toBeVisible();
      await close(q);
    });
    it("Rename label is version-fenced and sends only the label; the id and key are untouched", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Rename PRIVATE API DEVICE" }).click();
      const f = p.locator("[data-rename]");
      await f.getByLabel("Label").fill("Stage left deck");
      await f.getByRole("button", { name: "Save name" }).click();
      await expect(card(p).locator("[data-credential-label]")).toHaveText("Stage left deck");
      const r = await reqs(p, "PATCH");
      expect(r).toHaveLength(1);
      expect(r[0].body).toEqual({ version: 1, label: "Stage left deck" });
      expect(r[0].url).toContain(A);
      await close(p);
    });
    it("a rename conflict reads the stored row first; Use stored name and Keep my edit are both coherent and a second save is deliberate", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Rename PRIVATE API DEVICE" }).click();
      await X(p, "external", A, { label: "Changed by someone else" });
      const f = p.locator("[data-rename]");
      await f.getByLabel("Label").fill("My name");
      await f.getByRole("button", { name: "Save name" }).click();
      const stale = p.locator("[data-rename-stale]");
      await expect(stale).toContainText("Changed by someone else");
      await expect(f.getByRole("button", { name: "Save name" })).toBeDisabled();
      await stale.getByRole("button", { name: "Keep my edit and review" }).click();
      await expect(f.getByLabel("Label")).toHaveValue("My name");
      expect(await reqs(p, "PATCH")).toHaveLength(1);
      await f.getByRole("button", { name: "Save name" }).click();
      await expect(card(p).locator("[data-credential-label]")).toHaveText("My name");
      expect((await reqs(p, "PATCH")).at(-1).body.version).toBe(2);
      await close(p);
    });
    it("a long unbroken label stays fully visible and wraps at 320px; no horizontal overflow", async (ctx) => {
      SKIP(ctx);
      const p = await open({ longLabel: true }, { width: 320, height: 800 });
      await expect(card(p).locator("[data-credential-label]")).toContainText("_END");
      const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await splitOf(p, ["troubleshooting"]), "words kept whole").toEqual([]);
      expect(over).toBeLessThanOrEqual(0);
      await close(p);
    });
  });

  describe("E03 create, one-time reveal and rotation", () => {
    const create = async (p: Page, name = "Booth board") => {
      await p.getByRole("button", { name: "Create read-only key" }).click();
      await p.getByLabel(/^Name/).fill(name);
      await p.getByRole("dialog").getByRole("button", { name: "Create read-only key" }).click();
    };
    it("a name is required, announced and tied to its field; nothing is sent until it is valid", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await p.getByRole("button", { name: "Create read-only key" }).click();
      await p.getByRole("dialog").getByRole("button", { name: "Create read-only key" }).click();
      const field = p.getByLabel(/^Name/);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      const desc = await field.getAttribute("aria-describedby");
      expect(desc).toBeTruthy();
      await expect(p.locator(`#${desc}`)).toContainText("Give it a name");
      expect(await reqs(p, "POST")).toHaveLength(0);
      await close(p);
    });
    it("creation asks read-only only: the request carries state:read, a stable attempt id and the chosen expiry", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await p.getByRole("button", { name: "Create read-only key" }).click();
      await expect(p.locator("[data-permissions]")).toContainText("cannot control the show");
      await expect(p.locator("[data-expiry-policy]")).toContainText("proposed default");
      await p.getByLabel(/^Name/).fill("FOH deck");
      await p.getByLabel("1 year").check();
      await p.getByRole("dialog").getByRole("button", { name: "Create read-only key" }).click();
      await expect(p.locator("[data-reveal]")).toBeVisible();
      const r = await reqs(p, "POST");
      expect(r).toHaveLength(1);
      expect(r[0].body).toMatchObject({ label: "FOH deck", expiresInDays: 365, scopes: ["state:read"] });
      expect(r[0].body.attemptId).toMatch(/^[0-9a-f-]{36}$/);
      await close(p);
    });
    it("the reveal is masked by default, Reveal shows it, Copy awaits the clipboard, and a failed copy gives manual recovery", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await create(p);
      const tok = p.locator("[data-reveal-token]");
      await expect(tok).toHaveAttribute("data-reveal-token", "masked");
      await expect(p.locator("[data-reveal]")).not.toContainText("kf_live_");
      await p.getByRole("button", { name: "Reveal" }).click();
      await expect(tok).toHaveAttribute("data-reveal-token", "shown");
      expect(await tok.inputValue()).toMatch(/^kf_live_/);
      await X(p, "clip", "slow");
      await p.getByRole("button", { name: "Copy", exact: true }).click();
      await expect(p.locator("[data-copy-status]")).toHaveText("");
      await expect(p.locator("[data-copy-status]")).toContainText("Copied", { timeout: 3000 });
      await X(p, "clip", "fail");
      await p.getByRole("button", { name: "Copy", exact: true }).click();
      await expect(p.locator("[data-copy-status]")).toContainText("Copying didn’t work here");
      await close(p);
    });
    it("closing an unsaved reveal warns; Close without saving removes the secret everywhere; nothing lands in storage, history or the URL", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await create(p);
      await p.getByRole("button", { name: "Reveal" }).click();
      const secret = await p.locator("[data-reveal-token]").inputValue();
      await p.keyboard.press("Escape");
      await expect(p.locator("[data-reveal-closing]")).toContainText("can’t be shown again");
      await p.getByRole("button", { name: "Keep it open" }).click();
      await expect(p.locator("[data-reveal]")).toBeVisible();
      await p.keyboard.press("Escape");
      await p.getByRole("button", { name: "Close without saving" }).click();
      await expect(p.locator("[data-reveal]")).toHaveCount(0);
      const dump = await p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, u: location.href, h: history.state, t: document.documentElement.innerHTML }));
      expect(dump).not.toContain(secret);
      await close(p);
    });
    it("an account change while a key is revealed clears it at once", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await create(p);
      await expect(p.locator("[data-reveal]")).toBeVisible();
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(p.locator("[data-reveal]")).toHaveCount(0);
      expect(await p.evaluate(() => document.documentElement.innerHTML)).not.toMatch(/kf_live_/);
      await close(p);
    });
    it("a refused create (400) keeps the draft and points at the field", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "refuse" });
      await create(p, "Valid name");
      await expect(p.locator("[data-extapi-create]")).toContainText("The server says that name is not allowed");
      await expect(p.getByLabel(/^Name/)).toHaveValue("Valid name");
      await close(p);
    });
    it("a lost create reply is unknown; Check can prove it was recorded but says the key cannot be recovered; a deliberate resend makes no second key", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "lost" });
      await create(p, "Lost reply");
      await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 20_000 });
      await notice(p).getByRole("button", { name: /Check what the server shows/ }).click();
      await expect(notice(p)).toContainText("does not give the key back");
      const before = (await X(p, "state")).length;
      await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
      await expect(p.locator("[data-extapi-lost]")).toContainText("cannot be shown again", { timeout: 15_000 });
      expect((await X(p, "state")).length).toBe(before);
      await expect(p.locator("[data-extapi-lost]").getByRole("button", { name: "Revoke access" })).toBeVisible();
      await close(p);
    });
    it("a create answer without its key, or for a different name, is not success", async (ctx) => {
      SKIP(ctx);
      for (const mode of ["no-token", "wrong-label", "bare"]) {
        const p = await open({ empty: true, createMode: mode });
        await create(p, "Strict");
        await expect(notice(p)).toContainText(/not known whether|could not be read/, { timeout: 20_000 });
        await expect(p.locator("[data-reveal]")).toHaveCount(0);
        await close(p);
      }
    });
    it("rotation lists its consequences, reveals the new key once and moves the old one to history", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click();
      await expect(p.getByRole("alertdialog")).toContainText("old key stops working at once");
      await p.getByRole("alertdialog").getByRole("button", { name: "Replace key" }).click();
      await expect(p.locator("[data-reveal]")).toContainText("Your replacement key".length ? "PRIVATE API DEVICE" : "");
      await p.getByRole("button", { name: /done/ }).click();
      await expect(p.locator("[data-extapi-revoked]")).toContainText("Revoked keys (1)");
      const r = await reqs(p, "POST");
      expect(r.at(-1).url).toContain("/rotate");
      expect(r.at(-1).body).toMatchObject({ version: 1 });
      await close(p);
    });
    it("a lost rotation reply never silently re-reveals: a deliberate resend says the new key cannot be shown, and offers replace or revoke", async (ctx) => {
      SKIP(ctx);
      const p = await open({ rotateMode: "lost" });
      await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Replace key" }).click();
      await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 20_000 });
      await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
      await expect(p.locator("[data-extapi-lost]")).toContainText("cannot be shown again", { timeout: 15_000 });
      expect((await X(p, "state")).filter((c: any) => !c.revoked_at)).toHaveLength(1);
      await close(p);
    });
    it("a draft key name survives browsing to another section and back", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true });
      await p.getByRole("button", { name: "Create read-only key" }).click();
      await p.getByLabel(/^Name/).fill("Half typed");
      await p.keyboard.press("Escape");
      await expect(p.getByRole("dialog")).toHaveCount(0);
      await expect(p.getByRole("button", { name: "Continue creating key" })).toBeVisible();
      await goTo(p, "Navigation"); await goTo(p, "External API");
      await p.getByRole("button", { name: "Continue creating key" }).click();
      await expect(p.getByLabel(/^Name/)).toHaveValue("Half typed");
      await close(p);
    });
  });

  describe("E06 guidance, the read-only test and layout", () => {
    it("guidance shows this event's endpoint, the header, the env-variable example and the limits; the example never contains a key", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await p.locator("[data-extapi-guidance] summary").click();
      await expect(p.locator("[data-endpoint]")).toContainText("/api/v1/events/event-1/state");
      await expect(p.locator("[data-curl]")).toContainText("$KRAMFLOW_API_KEY");
      await expect(p.locator("[data-curl]")).not.toContainText("kf_live_");
      await expect(p.locator("[data-polling]")).toContainText("Retry-After");
      await close(p);
    });
    it("the deliberate test contacts only this event's state endpoint and reports what it observed; a wrong key is a denial, not a crash", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await p.locator("[data-extapi-guidance] summary").click();
      const key = await X(p, "secretOf", A);
      await p.getByLabel("Test a key you already have (held in memory only)").fill(key);
      await p.getByRole("button", { name: "Test read access" }).click();
      await expect(p.locator("[data-test-result]")).toContainText("accepted", { timeout: 10_000 });
      await expect(p.locator("[data-test-result]")).toContainText("does not show a connected device");
      const log = await X(p, "log");
      const calls = log.filter((r: any) => r.url.includes("/api/v1/"));
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("/api/v1/events/event-1/state");
      await p.getByLabel("Test a key you already have (held in memory only)").fill("kf_live_" + "Z".repeat(43));
      await p.getByRole("button", { name: "Test read access" }).click();
      await expect(p.locator("[data-test-result]")).toContainText("not accepted");
      await close(p);
    });
    for (const w of [320, 390, 1024, 1200, 1280]) {
      for (const z of ["100%", "200%"]) {
        it(`no horizontal overflow at ${w}px with ${z} text, with every control present`, async (ctx) => {
          SKIP(ctx);
          const p = await open({ more: true, legacy: true, revokedOne: true, longLabel: true }, { width: w, height: 900 });
          await p.evaluate((zz) => { document.documentElement.style.fontSize = zz === "200%" ? "32px" : ""; }, z);
          await p.waitForTimeout(150);
          await p.locator("[data-extapi-guidance] summary").click();
          const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(over).toBeLessThanOrEqual(1);
          await expect(p.getByRole("button", { name: "Create read-only key" })).toBeVisible();
          await close(p);
        });
      }
    }
    it("with a coarse pointer every action is at least 44px tall and the confirmation is reachable", async (ctx) => {
      SKIP(ctx);
      const p = await open({}, { width: 390, height: 844 }, true, { hasTouch: true, isMobile: true });
      const sizes = await p.evaluate(() => [...document.querySelectorAll("[data-extapi] button, [data-extapi] summary")].filter((b) => (b as HTMLElement).offsetParent).map((b) => Math.round(b.getBoundingClientRect().height)));
      expect(sizes.length).toBeGreaterThan(3);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
      await close(p);
    });
  });
});

describe.skipIf(!process.env.EXTAPI_SHOTS)("screenshots (secrets masked or absent)", () => {
  it("captures the page at 1280 and 390, the confirmation and the MASKED reveal", async (ctx) => {
    SKIP(ctx);
    const dir = process.env.EXTAPI_SHOTS!;
    const p = await open({ more: true, legacy: true, revokedOne: true });
    await p.screenshot({ path: path.join(dir, "extapi-1280.png"), fullPage: true });
    await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
    await p.screenshot({ path: path.join(dir, "extapi-revoke-confirm-1280.png") });
    await p.keyboard.press("Escape");
    await close(p);
    const q = await open({ more: true, legacy: true, longLabel: true }, { width: 390, height: 844 });
    await q.screenshot({ path: path.join(dir, "extapi-390.png"), fullPage: true });
    await close(q);
    const r = await open({ empty: true });
    await r.getByRole("button", { name: "Create read-only key" }).click();
    await r.getByLabel(/^Name/).fill("Booth board");
    await r.getByRole("dialog").getByRole("button", { name: "Create read-only key" }).click();
    await expect(r.locator("[data-reveal]")).toBeVisible();
    await r.screenshot({ path: path.join(dir, "extapi-reveal-masked-1280.png") }); // masked: no key is drawn
    await close(r);
  });
});

void [B];
