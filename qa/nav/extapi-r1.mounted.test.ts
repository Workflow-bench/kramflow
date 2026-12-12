// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__ext, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Settings 07 R1: External API corrections (F1 bound intent and expiry, F2 late create vs newer draft, F3 refusal wording) through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (list, create, rename, rotate, revoke and every failure) is scripted in
// qa/nav/extapi-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database, and no real key exists (tokens are synthetic strings made for these tests).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "extapi-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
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
const card = (p: Page, id = A) => p.locator(`[data-credential="${id}"]`);
const reqs = (p: Page, m?: string) => X(p, "log").then((l: any[]) => (m ? l.filter((r) => r.method === m && r.url.includes("/integrations")) : l));
const close = async (p: Page) => { await p.context().close(); };
const notice = (p: Page) => p.locator("[data-extapi-notices]");


describe("External API R1 corrections (mounted, controlled transport)", () => {
  const openCreate = async (p: Page, name: string) => {
    await p.getByRole("button", { name: "Create read-only key" }).click();
    await p.getByLabel(/^Name/).fill(name);
  };
  const submit = (p: Page) => p.locator("[data-extapi-create]").getByRole("button", { name: "Create read-only key", exact: true }).click();
  describe("F1 expiry and frozen intent", { timeout: 120_000 }, () => {
    it("a create answered with a credential of ANOTHER lifetime is not success: no reveal, an unknown notice", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "wrong-expiry" });
      await openCreate(p, "Expiry mismatch"); await p.getByLabel("30 days").check(); await submit(p);
      await expect(notice(p)).toContainText(/not known whether|could not be read/, { timeout: 20_000 });
      await expect(p.locator("[data-reveal]")).toHaveCount(0);
      await close(p);
    });
    it("each lifetime option is sent as chosen and confirmed only by exactly that lifetime", async (ctx) => {
      SKIP(ctx);
      for (const [label, days] of [["30 days", 30], ["90 days (suggested)", 90], ["180 days", 180], ["1 year", 365], ["No expiry", null]] as const) {
        const p = await open({ empty: true });
        await openCreate(p, `Life ${days}`); await p.getByLabel(label).check(); await submit(p);
        await expect(p.locator("[data-reveal]")).toBeVisible();
        expect((await reqs(p, "POST"))[0].body.expiresInDays).toBe(days);
        await close(p);
      }
    });
    it("a rotation whose replacement has a different expiry is unknown: no reveal, no success note", async (ctx) => {
      SKIP(ctx);
      const p = await open({ rotateMode: "wrong-expiry" });
      await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Replace key" }).click();
      await expect(notice(p)).toContainText(/not known whether|could not be read/, { timeout: 20_000 });
      await expect(p.locator("[data-reveal]")).toHaveCount(0);
      await close(p);
    });
    it("a deliberate resend of an unchanged lost create replays (same attempt id); changed content after Stop tracking uses a NEW attempt id", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await openCreate(p, "First name"); await submit(p);
      await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible({ timeout: 22_000 });
      await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
      if (!(await p.getByLabel(/^Name/).isVisible())) await p.getByRole("button", { name: "Continue creating key", exact: true }).click();
      await p.getByLabel(/^Name/).fill("Second name"); await X(p, "mode", "createMode", "ok"); await submit(p);
      await expect(p.locator("[data-reveal]")).toBeVisible();
      const posts = await reqs(p, "POST");
      expect(posts).toHaveLength(2);
      expect(posts[0].body.attemptId).not.toBe(posts[1].body.attemptId);
      expect(posts[1].body.label).toBe("Second name");
      await close(p);
    });
  });
  describe("F2 a late create keeps newer draft work", { timeout: 120_000 }, () => {
    const toStopped = async (p: Page) => {
      await openCreate(p, "First name"); await submit(p);
      await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible({ timeout: 22_000 });
      await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
      if (!(await p.getByLabel(/^Name/).isVisible())) await p.getByRole("button", { name: "Continue creating key", exact: true }).click();
    };
    const finish = async (p: Page) => { await expect(p.locator("[data-reveal]")).toBeVisible(); await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click(); await expect(p.locator("[data-reveal]")).toHaveCount(0); await p.locator("#create-credential-btn").click(); };
    it("a different newer name and expiry survive the late success and its reveal", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await toStopped(p);
      await p.getByLabel(/^Name/).fill("NEWER UNSAVED NAME"); await p.getByLabel("180 days").check();
      await X(p, "release"); await finish(p);
      await expect(p.getByLabel(/^Name/)).toHaveValue("NEWER UNSAVED NAME");
      await expect(p.getByLabel("180 days")).toBeChecked();
      await expect(p.locator("[data-extapi-create]")).toContainText("An earlier request already created “First name”");
      await close(p);
    });
    it("later typing that returns to the SAME value is still newer work and survives", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await toStopped(p);
      await p.getByLabel(/^Name/).fill("First nam"); await p.getByLabel(/^Name/).fill("First name");
      await X(p, "release"); await finish(p);
      await expect(p.getByLabel(/^Name/)).toHaveValue("First name");
      await close(p);
    });
    it("the surviving draft is a NEW create intent: saving it sends a different attempt id and creates a second key deliberately", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await toStopped(p);
      await p.getByLabel(/^Name/).fill("NEWER UNSAVED NAME");
      await X(p, "release"); await finish(p);
      await X(p, "mode", "createMode", "ok"); await submit(p);
      await expect(p.locator("[data-reveal]")).toBeVisible();
      const posts = await reqs(p, "POST");
      expect(posts).toHaveLength(2);
      expect(posts[1].body.attemptId).not.toBe(posts[0].body.attemptId);
      expect(posts[1].body.label).toBe("NEWER UNSAVED NAME");
      await close(p);
    });
    it("an untouched draft is still finished by its own request (no stale draft left behind)", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await openCreate(p, "Only name"); await submit(p);
      await expect(notice(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible({ timeout: 22_000 });
      await X(p, "release");
      await expect(p.locator("[data-reveal]")).toBeVisible();
      await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
      await expect(p.getByRole("button", { name: "Create read-only key" })).toBeVisible();
      await p.locator("#create-credential-btn").click();
      await expect(p.getByLabel(/^Name/)).toHaveValue("");
      await close(p);
    });
    it("a late REFUSAL is not attached to an unrelated newer draft", async (ctx) => {
      SKIP(ctx);
      const p = await open({ empty: true, createMode: "hold" });
      await toStopped(p);
      await p.getByLabel(/^Name/).fill("NEWER UNSAVED NAME");
      await X(p, "release", 400);
      await p.waitForTimeout(300);
      await expect(p.getByLabel(/^Name/)).toHaveValue("NEWER UNSAVED NAME");
      await expect(p.locator("[data-extapi-create]")).not.toContainText("Access withdrawn");
      await close(p);
    });
  });
  describe("F3 refusal wording", () => {
    const replace = async (p: Page) => { await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click(); };
    const confirmReplace = (p: Page) => p.getByRole("alertdialog").getByRole("button", { name: "Replace key", exact: true }).click();
    const note = (p: Page) => p.locator("[data-extapi-note]");
    it("revoked elsewhere: says it no longer works, that no replacement was made, and never that the old key works", async (ctx) => {
      SKIP(ctx);
      const p = await open(); await replace(p);
      await X(p, "external", A, { revoked_at: new Date().toISOString() }); await confirmReplace(p);
      await expect(note(p)).toContainText("already revoked"); await expect(note(p)).toContainText("no longer works"); await expect(note(p)).toContainText("created no replacement");
      await expect(note(p)).not.toContainText(/still works|old key still/);
      await close(p);
    });
    it("expired: says it no longer works and offers a new key, never that it works", async (ctx) => {
      SKIP(ctx);
      const p = await open(); await replace(p);
      await X(p, "expireNow", A); await confirmReplace(p);
      await expect(note(p)).toContainText("has expired"); await expect(note(p)).not.toContainText(/still works|old key still/);
      await close(p);
    });
    it("stale (renamed elsewhere): unknown until the list is read again, not a promise either way", async (ctx) => {
      SKIP(ctx);
      const p = await open(); await replace(p);
      await X(p, "external", A, { label: "Renamed elsewhere" }); await confirmReplace(p);
      await expect(note(p)).toContainText("not known until the list is read again"); await expect(note(p)).not.toContainText(/still works|still active/);
      await expect(card(p).locator("[data-credential-label]")).toHaveText("Renamed elsewhere");
      await close(p);
    });
    it("missing and transient failures stay unknown and never claim the old key works", async (ctx) => {
      SKIP(ctx);
      const p = await open({ refuse: "404cred", refuseOn: "rotate" }); await replace(p); await confirmReplace(p);
      await expect(note(p)).toContainText("isn't available"); await expect(note(p)).toContainText("not known"); await expect(note(p)).not.toContainText(/still works/);
      await close(p);
      const q = await open({ rotateMode: "server-error" }); await replace(q); await confirmReplace(q);
      await expect(notice(q)).toContainText(/not known whether|may or may not/, { timeout: 20_000 });
      await expect(q.locator("[data-extapi-note]")).not.toContainText(/still works/);
      await close(q);
    });
    it("Revoke refusals distinguish this request's result from the global state", async (ctx) => {
      SKIP(ctx);
      const p = await open();
      await card(p).getByRole("button", { name: "Revoke access for PRIVATE API DEVICE" }).click();
      await X(p, "external", A, { label: "Renamed elsewhere" });
      await p.getByRole("alertdialog").getByRole("button", { name: "Revoke access", exact: true }).click();
      await expect(note(p)).toContainText("This request revoked nothing"); await expect(note(p)).toContainText("not known until the list is read again");
      await expect(note(p)).not.toContainText(/Nothing was revoked\./);
      await close(p);
    });
  });
});

describe.skipIf(!process.env.EXTAPI_SHOTS)("R1 screenshots (no key is drawn)", () => {
  it("captures the corrected refusal note and the surviving newer draft", async (ctx) => {
    SKIP(ctx);
    const dir = process.env.EXTAPI_SHOTS!;
    const p = await open();
    await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click();
    await X(p, "external", A, { revoked_at: new Date().toISOString() });
    await p.getByRole("alertdialog").getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(p.locator("[data-extapi-note]")).toContainText("no longer works");
    await expect(p.getByRole("alertdialog")).toHaveCount(0); // wait for the exit animation: no half-faded dialog in the picture
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(dir, "r1-f3-refusal-note-1280.png") });
    await close(p);
    const q = await open({ empty: true });
    await q.getByRole("button", { name: "Create read-only key" }).click();
    await q.getByLabel(/^Name/).fill("NEWER UNSAVED NAME");
    await q.screenshot({ path: path.join(dir, "r1-f2-draft-1280.png") });
    await close(q);
  });
});
