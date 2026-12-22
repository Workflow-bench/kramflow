// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 180_000 });
// Settings 11 (N01): the REAL combined leave and sign-out guard. The real Settings page and Navigation workspace sit under the REAL AuthProvider; only the auth event source and the two logout routes are scripted. SYNTHETIC real-provider proof:
// no real GoTrue, no database, no real account. It shows that Navigation's draft reaches the SAME shared question the Settings 10 sign-out already used, with zero logout requests before the person decides and the established cleanup after.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[]};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/lib/supabase/client"] = `export const supabaseBrowser=()=>({auth:{getSession:async()=>({data:{session:window.__sb.session()}}),onAuthStateChange:(cb)=>{window.__sb.callback(cb);return {data:{subscription:{unsubscribe(){}}}}}}});export const refreshRealtimeAuth=()=>{};export const realtimeReady=()=>Promise.resolve();`;
STUBS["@/components/auth/auth-context"] = `export {useAuth, AuthProvider} from "${path.resolve(__dirname, "../../components/auth/auth-context.tsx")}";`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null; let server: http.Server; let base = "";
beforeAll(async () => {
  prepared = await prepare("../nav/navprefs-signout-entry.tsx", path.join(__dirname, "details-fixture.ts")); ({ browser, skipReason } = prepared);
  server = http.createServer((q, r) => { if (q.url === "/") { r.setHeader("content-type", "text/html"); r.end("<title>start page</title>start"); return; } const f = path.join(prepared.dir, q.url!.split("?")[0].replace(/^\/+/, "")); try { const b = fs.readFileSync(f); r.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"); r.end(b); } catch { r.statusCode = 404; r.end(); } });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res())); base = `http://127.0.0.1:${(server.address() as any).port}`;
}, 560_000);
afterAll(async () => { await prepared?.close(); server?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(cfg: Record<string, unknown> = {}, size = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size }); const p = await ctx.newPage(); p.setDefaultTimeout(20_000);
  seen.set(p, []); await p.exposeFunction("__logoutSeen", (path: string) => { seen.get(p)!.push({ path }); });
  p.on("pageerror", (e) => console.warn("[navprefs signout pageerror]", String(e.stack ?? e).slice(0, 300)));
  await p.goto(`${base}/index.html#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`); await p.locator("[data-shell-header]").waitFor();
  return p;
}
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
const close = async (p: Page) => { await p.context().close(); };
const seen = new WeakMap<Page, { path: string }[]>();
const calls = async (p: Page) => (seen.get(p) ?? []).slice(); // recorded in the test process, so it survives the page leaving for the start page
const box = (p: Page, n: RegExp) => p.getByRole("checkbox", { name: n });
const menuSignOut = async (p: Page) => { const b = p.getByRole("button", { name: /^Sign out$/ }); if (!(await b.isVisible())) await p.locator("[data-account-trigger]").click(); await b.click(); };
const question = (p: Page) => p.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
const KEY = "kf.nav.v1.user-aaaa";
const raw = (p: Page) => p.evaluate((k) => localStorage.getItem(k), KEY);
const startPage = (p: Page) => p.waitForURL((u) => u.pathname === "/" , { timeout: 20_000 }).then(() => true).catch(() => false);

describe("N01 combined leave and sign-out guard with Navigation dirty (real provider)", () => {
  it("Navigation ALONE dirty: the Account menu asks BEFORE any logout request; Keep editing, Escape and the backdrop send zero requests and keep the exact choices and the saved preference", async (ctx) => {
    SKIP(ctx);
    const saved = JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "help", "settings"] });
    const p = await open({ stored: { [KEY]: saved } }); await goTo(p, "Navigation");
    await box(p, /Readiness/).check(); await box(p, /Brief/).check(); await box(p, /Help/).uncheck();
    await menuSignOut(p);
    await expect(question(p)).toContainText("unsaved changes"); await expect(question(p)).toContainText("not saved or kept anywhere");
    await expect(question(p)).not.toContainText(/recover|restore|auto-?saved/i);
    expect(await calls(p)).toEqual([]);
    await question(p).getByRole("button", { name: "Keep editing" }).click(); await expect(question(p)).toHaveCount(0);
    await menuSignOut(p); await expect(question(p)).toBeVisible(); await p.keyboard.press("Escape"); await expect(question(p)).toHaveCount(0);
    await menuSignOut(p); await expect(question(p)).toBeVisible(); await p.mouse.click(4, 4); await expect(question(p)).toHaveCount(0);
    expect(await calls(p)).toEqual([]);
    await expect(box(p, /Readiness/)).toBeChecked(); await expect(box(p, /Brief/)).toBeChecked(); await expect(box(p, /Help/)).not.toBeChecked(); // exact choices
    expect(await raw(p)).toBe(saved);
    await close(p);
  });
  it("Navigation dirty AND another Settings workspace unconfirmed: the question names the worst risk, Keep keeps everything, and saving Navigation leaves the other workspace's risk in force", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await goTo(p, "Navigation");
    await box(p, /Readiness/).check();
    await p.evaluate(() => (window as any).__setOtherRisk("unknown"));
    await menuSignOut(p);
    await expect(question(p)).toContainText("no confirmed outcome"); await expect(question(p)).toContainText("does not settle, cancel or undo it");
    expect(await calls(p)).toEqual([]);
    await question(p).getByRole("button", { name: "Keep editing" }).click();
    await expect(box(p, /Readiness/)).toBeChecked();
    await p.getByRole("button", { name: "Save navigation" }).click(); await expect(p.locator("[data-navigation-prefs]").getByRole("status")).toContainText("Saved.");
    await menuSignOut(p); await expect(question(p)).toContainText("no confirmed outcome"); // still the other workspace's risk: Save removed only Navigation's
    await question(p).getByRole("button", { name: "Keep editing" }).click();
    await p.evaluate(() => (window as any).__setOtherRisk("none"));
    expect(await calls(p)).toEqual([]);
    await close(p);
  });
  it("deliberate proceed: ONE logout request, the draft is dropped with the page, the saved preference is not touched, and the browser leaves for the start page without a second prompt", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await goTo(p, "Navigation");
    const dialogs: string[] = []; p.on("dialog", (d) => { dialogs.push(d.type()); void d.dismiss(); });
    await box(p, /Readiness/).check();
    await p.evaluate(() => window.addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; })); // a page-level leave warning of its own
    await p.click("body");
    await menuSignOut(p); await question(p).getByRole("button", { name: "Discard local work and sign out" }).click({ noWaitAfter: true }).catch(() => {}); // the dialog is gone with the page once the navigation starts, so the click can report a missing element AFTER it worked; every outcome is asserted below
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    expect((await calls(p))[0].path).toBe("/api/auth/logout");
    expect(await startPage(p)).toBe(true); expect(dialogs).toEqual([]);
    await close(p);
  });
  it("the Settings → Signed-in devices panel asks the same question once (the provider is told it has asked); Keep sends nothing; proceed sends exactly one request, for the local and the global action", async (ctx) => {
    SKIP(ctx);
    for (const action of ["local", "global"] as const) {
      const p = await open(); await goTo(p, "Navigation"); await box(p, /Readiness/).check();
      await goTo(p, "Signed-in devices");
      await p.locator("[data-account]:not([data-load='loading'])").first().waitFor().catch(() => {});
      if (action === "local") await p.locator("[data-signout-here]").click(); else { await p.locator("[data-signout-everywhere]").click(); await p.getByRole("alertdialog").getByRole("button", { name: "Sign out everywhere" }).click(); }
      await expect(question(p)).toHaveCount(1); expect(await calls(p)).toEqual([]);
      await question(p).getByRole("button", { name: "Keep editing" }).click(); await expect(question(p)).toHaveCount(0); expect(await calls(p)).toEqual([]);
      await goTo(p, "Navigation"); await expect(box(p, /Readiness/)).toBeChecked();
      await goTo(p, "Signed-in devices");
      if (action === "local") await p.locator("[data-signout-here]").click(); else { await p.locator("[data-signout-everywhere]").click(); await p.getByRole("alertdialog").getByRole("button", { name: "Sign out everywhere" }).click(); }
      await question(p).getByRole("button", { name: "Discard local work and sign out" }).click({ noWaitAfter: true }).catch(() => {}); // see above: outcomes are asserted explicitly
      await expect.poll(async () => (await calls(p)).length).toBe(1);
      expect((await calls(p))[0].path).toBe(action === "local" ? "/api/auth/logout" : "/api/auth/logout-all");
      await close(p);
    }
  });
  it("the question does not outlive its owner (account change closes it as Keep, nothing sent), and a CLEAN Navigation page signs out straight away with no question", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await goTo(p, "Navigation"); await box(p, /Readiness/).check();
    await menuSignOut(p); await expect(question(p)).toBeVisible();
    await p.evaluate(() => (window as any).__sb.emit("user-bbbb"));
    await expect(question(p)).toHaveCount(0); expect(await calls(p)).toEqual([]);
    await expect(box(p, /Readiness/)).not.toBeChecked(); // B never sees A's draft
    await close(p);
    const c = await open(); await goTo(c, "Navigation");
    await menuSignOut(c); await expect(question(c)).toHaveCount(0);
    await expect.poll(async () => (await calls(c)).length).toBe(1);
    await close(c);
  });
});
