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
// Early-input regression for the shared dialog focus hook (found while diagnosing the intermittent Escape failure in navprefs-signout.mounted.test.ts).
// Same harness as navprefs-signout.mounted.test.ts: the REAL Settings page and Navigation workspace under the REAL AuthProvider; only the auth event source and the logout routes are scripted. SYNTHETIC real-provider proof:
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
  const ctx = await browser!.newContext({ viewport: size }); const p = await ctx.newPage(); p.setDefaultTimeout(20_000); await p.addInitScript(HOLD_FRAMES);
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


// Deterministic stand-in for "the first animation frame after the dialog mounts is late" (a loaded machine): while window.__frameHold is in the future,
// every requestAnimationFrame callback is held back until it passes. The dialog's initial-focus step runs in such a frame callback.
// window.__escapeAtMount: an Escape key press delivered to whatever has keyboard focus in the same task that puts the dialog in the DOM (a microtask
// right after the commit), which is what the instrumented slow runs showed (the key arrived ~4ms after mount, before the first frame had moved focus).
const HOLD_FRAMES = `(() => { const raf = window.requestAnimationFrame.bind(window); window.__frameHold = 0; window.requestAnimationFrame = (cb) => raf((ts) => { const wait = window.__frameHold - performance.now(); if (wait > 0) setTimeout(() => cb(performance.now()), wait); else cb(ts); });
  const isDlg = (n) => n.nodeType === 1 && (n.matches("[role=alertdialog]") || n.querySelector("[role=alertdialog]"));
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (isDlg(n) && window.__escapeAtMount) { window.__escapeAtMountTarget = document.activeElement ? document.activeElement.tagName + ":" + (document.activeElement.textContent || "").trim().slice(0, 20) : "null"; (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); } }).observe(document, { childList: true, subtree: true });
})();`;
const early = (p: Page, on: boolean) => p.evaluate((x) => { (window as any).__escapeAtMount = x; if (x) (window as any).__escapeAtMountTarget = undefined; }, on);
// The question now appears a moment after the click (it first reads what other tabs are sending), so "no dialog yet" is no proof: wait until the dialog really mounted and the early Escape was delivered to it.
const escapeDelivered = (p: Page) => expect.poll(() => p.evaluate(() => (window as any).__escapeAtMountTarget ?? null)).not.toBeNull();
const SAVED = JSON.stringify({ v: 1, pinned: ["plan", "run", "displays", "help", "settings"] });
const inDialog = (p: Page) => question(p).evaluate((d) => d.contains(document.activeElement));
const hold = (p: Page, ms: number) => p.evaluate((n) => { (window as any).__frameHold = performance.now() + n; }, ms);

describe("Early input on the shared confirmation dialog (real Settings page, real AuthProvider; scripted logout routes)", () => {
  it("keyboard focus is inside the dialog as soon as it is on screen, even when the first animation frame is late", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: SAVED } }); await goTo(p, "Navigation");
    await box(p, /Readiness/).check();
    await hold(p, 1500); await menuSignOut(p); await question(p).waitFor();
    expect(await inDialog(p)).toBe(true);
    await close(p);
  });
  it("an Escape delivered as the dialog appears (before the first frame) cancels the question: no logout request, exact draft, saved preference kept — on the first and the second opening", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: SAVED } }); await goTo(p, "Navigation");
    await box(p, /Readiness/).check(); await box(p, /Brief/).check(); await box(p, /Help/).uncheck();
    for (const opening of ["first", "second"]) {
      await early(p, true); await menuSignOut(p); await escapeDelivered(p);
      await expect(question(p), `${opening} opening: an Escape delivered as the dialog appears must close the question`).toHaveCount(0);
      expect(await calls(p), `${opening} opening: no logout request`).toEqual([]);
      await early(p, false);
    }
    await expect(box(p, /Readiness/)).toBeChecked(); await expect(box(p, /Brief/)).toBeChecked(); await expect(box(p, /Help/)).not.toBeChecked();
    expect(await raw(p)).toBe(SAVED);
    await close(p);
  });
  it("that early Escape does not confirm: Keep editing is the outcome, and the person stays on the page", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: SAVED } }); await goTo(p, "Navigation");
    await box(p, /Readiness/).check();
    await early(p, true); await menuSignOut(p); await escapeDelivered(p);
    await expect(question(p)).toHaveCount(0);
    expect(await calls(p)).toEqual([]);
    expect(new URL(p.url()).pathname).not.toBe("/");
    await expect(box(p, /Readiness/)).toBeChecked();
    await close(p);
  });
});
