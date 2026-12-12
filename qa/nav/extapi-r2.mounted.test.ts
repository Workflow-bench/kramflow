// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__ext, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Settings 07 R2: one-time reveal ownership (a late or replayed result never replaces or discards another credential's unsaved secret) through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (list, create, rename, rotate, revoke and every failure) is scripted in
// qa/nav/extapi-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database, and no real key exists (tokens are synthetic strings made for these tests).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "extapi-fixture.ts")); ({ browser, skipReason } = prepared); }, 560_000);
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
  const p = await ctx.newPage(); p.setDefaultTimeout(10_000); await p.addInitScript(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, ms === 15000 ? 300 : ms, ...a); }); // harness only: the shared tracker's 15 s deadline fires after 300 ms (the real tracker code path, machine-load independent)
  p.on("pageerror", (e) => console.warn("[extapi pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "External API");
  if (settle) await p.locator("[data-extapi]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const card = (p: Page, id = A) => p.locator(`[data-credential="${id}"]`);
const close = async (p: Page) => { await p.context().close(); };
const notice = (p: Page) => p.locator("[data-extapi-notices]");



const submit = (p: Page) => p.locator("[data-extapi-create]").getByRole("button", { name: "Create read-only key", exact: true }).click();

describe("External API R2: one-time reveal ownership (mounted, controlled transport, synthetic keys)", { timeout: 120_000 }, () => {
  const secretOfLabel = async (p: Page, label: string) => { const st = await X(p, "state"); const c = st.find((x: any) => x.label === label); return c ? X(p, "secretOf", c.id) : null; };
  const shown = async (p: Page) => { await p.locator("[data-reveal]").getByRole("button", { name: "Reveal", exact: true }).click(); const v = await p.locator("[data-reveal-token]").inputValue(); await p.locator("[data-reveal]").getByRole("button", { name: "Hide", exact: true }).click(); return v; };
  const heldFirstThenSecond = async (p: Page, second = "Second unsaved key") => {
    await p.getByRole("button", { name: "Create read-only key" }).click(); await p.getByLabel(/^Name/).fill("First held key"); await submit(p);
    await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
    await expect(p.locator("[data-extapi-create]")).toHaveCount(0); // the unresolved create hides its dialog (exit animation) so the notice is reachable
    await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
    if (!(await p.getByLabel(/^Name/).isVisible())) await p.getByRole("button", { name: "Continue creating key", exact: true }).click();
    await p.getByLabel(/^Name/).fill(second);
  };
  const settle = async (p: Page, label: string) => { await p.waitForFunction((l) => (window as any).__ext.state().some((c: any) => c.label === l), label); await p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))); };

  it("create/create: the visible new key stays; the late older key waits behind it with a labelled pending note; closing one acts on that one only", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await heldFirstThenSecond(p);
    await X(p, "mode", "createMode", "ok"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    const second = await shown(p);
    await X(p, "release"); await settle(p, "First held key");
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key"); await expect(p.locator("[data-reveal]")).not.toContainText("for “First held key”");
    await expect(p.locator("[data-reveal-pending]")).toContainText("“First held key”");
    expect(await shown(p)).toBe(second);
    expect(second).toBe(await secretOfLabel(p, "Second unsaved key"));
    await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-reveal]")).toContainText("First held key"); await expect(p.locator("[data-reveal-token]")).toHaveAttribute("data-reveal-token", "masked");
    expect(await shown(p)).toBe(await secretOfLabel(p, "First held key"));
    await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-reveal]")).toHaveCount(0);
    await close(p);
  });
  it("reverse order: the later key is delivered first, the earlier one second; both stay reachable", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await heldFirstThenSecond(p); await submit(p);
    await p.waitForFunction(() => (window as any).__ext.heldCount() >= 2);
    await X(p, "releaseReverse"); await settle(p, "Second unsaved key");
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    await expect(p.locator("[data-reveal-pending]")).toContainText("“First held key”");
    await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-reveal]")).toContainText("First held key");
    await close(p);
  });
  it("the active result's copy status and its close warning are not disturbed by a late result, and closing acts only on it", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await heldFirstThenSecond(p); await X(p, "mode", "createMode", "ok"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    await p.locator("[data-reveal]").getByRole("button", { name: "Copy", exact: true }).click();
    await expect(p.locator("[data-copy-status]")).toContainText("Copied");
    await p.keyboard.press("Escape");
    await expect(p.locator("[data-reveal-closing]")).toBeVisible();
    await X(p, "release"); await settle(p, "First held key");
    await expect(p.locator("[data-reveal-closing]")).toBeVisible(); await expect(p.locator("[data-copy-status]")).toContainText("Copied");
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    await p.getByRole("button", { name: "Keep it open" }).click(); await expect(p.locator("[data-reveal-closing]")).toHaveCount(0);
    await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Close without saving" }).click();
    await expect(p.locator("[data-reveal]")).toContainText("First held key");
    await expect(p.locator("[data-copy-status]")).toHaveText("");
    await close(p);
  });
  it("create/rotate: a late replacement key waits behind an open new key and is shown after it", async (ctx) => {
    SKIP(ctx);
    const p = await open({ rotateMode: "hold" });
    await card(p).getByRole("button", { name: "Replace the key for PRIVATE API DEVICE" }).click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
    await expect(p.locator("[data-extapi-create]")).toHaveCount(0); // the unresolved create hides its dialog (exit animation) so the notice is reachable
    await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
    await p.getByRole("button", { name: "Create read-only key" }).click(); await p.getByLabel(/^Name/).fill("Booth board"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Booth board");
    await X(p, "release");
    await expect(p.locator("[data-reveal-pending]")).toContainText("PRIVATE API DEVICE");
    await expect(p.locator("[data-reveal]")).toContainText("Booth board");
    await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-reveal]")).toContainText("PRIVATE API DEVICE");
    await close(p);
  });
  it("a replay without a secret does not overwrite or discard a held original, and the original later clears the lost notice", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await p.getByRole("button", { name: "Create read-only key" }).click(); await p.getByLabel(/^Name/).fill("Replay key"); await submit(p);
    await expect(notice(p).getByRole("button", { name: /Send the same request again/ })).toBeVisible();
    await expect(p.locator("[data-extapi-create]")).toHaveCount(0);
    await notice(p).getByRole("button", { name: /Send the same request again/ }).click();
    await expect(p.locator("[data-extapi-lost]")).toContainText("cannot be shown again", { timeout: 15_000 });
    expect(await p.locator("[data-reveal]").count()).toBe(0);
    await X(p, "release");
    await expect(p.locator("[data-reveal]")).toContainText("Replay key");
    await expect(p.locator("[data-extapi-lost]")).toHaveCount(0);
    expect(await shown(p)).toBe(await secretOfLabel(p, "Replay key"));
    await close(p);
  });
  it("account change clears the active AND every queued result: no key text, no pending note, nothing in storage or URL", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await heldFirstThenSecond(p); await X(p, "mode", "createMode", "ok"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    const s2 = await shown(p);
    await X(p, "release"); await settle(p, "First held key");
    await expect(p.locator("[data-reveal-pending]")).toBeVisible();
    const s1 = await secretOfLabel(p, "First held key");
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.locator("[data-reveal]")).toHaveCount(0); await expect(p.locator("[data-reveal-pending]")).toHaveCount(0);
    const dump = await p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, u: location.href, t: document.documentElement.innerHTML }));
    expect(dump).not.toContain(s1); expect(dump).not.toContain(s2);
    await close(p);
  });
  it("a pending result stays discoverable when the active one is deliberately dismissed, and masked keys never appear in the DOM", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await heldFirstThenSecond(p); await X(p, "mode", "createMode", "ok"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key");
    await X(p, "release"); await settle(p, "First held key");
    const s1 = await secretOfLabel(p, "First held key"), s2 = await secretOfLabel(p, "Second unsaved key");
    const html = await p.evaluate(() => document.documentElement.innerHTML); expect(html).not.toContain(s1); expect(html).not.toContain(s2);
    await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Close without saving" }).click();
    await expect(p.locator("[data-reveal]")).toContainText("First held key");
    await expect(p.locator("[data-reveal-token]")).toHaveAttribute("data-reveal-token", "masked");
    await close(p);
  });
  it("controls: one ordinary result is unchanged (no pending note, Done finishes it) and a newer draft still survives", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true });
    await p.getByRole("button", { name: "Create read-only key" }).click(); await p.getByLabel(/^Name/).fill("Only key"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Only key"); await expect(p.locator("[data-reveal-pending]")).toHaveCount(0);
    await p.locator("[data-reveal]").getByRole("button", { name: /saved it/ }).click();
    await expect(p.locator("[data-reveal]")).toHaveCount(0);
    await close(p);
  });
});

describe.skipIf(!process.env.EXTAPI_SHOTS)("R2 screenshots (masked, synthetic)", () => {
  it("captures the active reveal with a pending key waiting", async (ctx) => {
    SKIP(ctx);
    const p = await open({ empty: true, createMode: "hold" });
    await p.getByRole("button", { name: "Create read-only key" }).click(); await p.getByLabel(/^Name/).fill("First held key"); await submit(p);
    await expect(notice(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
    await expect(p.locator("[data-extapi-create]")).toHaveCount(0); // the unresolved create hides its dialog (exit animation) so the notice is reachable
    await notice(p).getByRole("button", { name: "Stop tracking", exact: true }).click();
    if (!(await p.getByLabel(/^Name/).isVisible())) await p.getByRole("button", { name: "Continue creating key", exact: true }).click();
    await p.getByLabel(/^Name/).fill("Second unsaved key"); await X(p, "mode", "createMode", "ok"); await submit(p);
    await expect(p.locator("[data-reveal]")).toContainText("Second unsaved key"); await X(p, "release");
    await expect(p.locator("[data-reveal-pending]")).toBeVisible(); await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(process.env.EXTAPI_SHOTS!, "r2-active-with-pending-1280.png") });
    await close(p);
  });
});
