// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 180_000 });
// Settings 11 R1: a Save whose result could not be verified, through the REAL shared sign-out question and leave guard. Real Settings page, Navigation workspace, work-risk registry and AuthProvider (qa/nav/navprefs-signout-entry.tsx);
// the auth event source and logout routes are scripted (SYNTHETIC real-provider proof). Storage faults are method faults wrapped around the browser's NATIVE localStorage, so `raw` is the value actually held. No account, server or database.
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
  p.on("pageerror", (e) => console.warn("[navprefs uncertain pageerror]", String(e.stack ?? e).slice(0, 300)));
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
const startPage = (p: Page) => p.waitForURL((u) => u.pathname === "/" , { timeout: 20_000 }).then(() => true).catch(() => false);


type Fault = { readDenied?: boolean; denyReadAfterWrite?: boolean; throwWrite?: boolean; dropWrite?: boolean };
/** Wrap native storage. Counts every set/remove of a navigation key, including ones that throw or are dropped. */
async function instrument(p: Page) {
  await p.evaluate(() => {
    const S = Storage.prototype, get = S.getItem, set = S.setItem, rem = S.removeItem, back = History.prototype.back;
    const nav = (k: string) => String(k).startsWith("kf.nav.");
    const f = ((window as any).__f = { writes: 0, mode: {} as any, wrote: false, backs: 0, trapBack: false });
    (window as any).__rawNow = (k: string) => get.call(localStorage, k);
    (window as any).__peer = (k: string, v: string) => { set.call(localStorage, k, v); window.dispatchEvent(new StorageEvent("storage", { key: k })); };
    (window as any).__peerQuiet = (k: string, v: string) => { set.call(localStorage, k, v); };
    S.getItem = function (k) { if (nav(k) && (f.mode.readDenied || (f.mode.denyReadAfterWrite && f.wrote))) throw new DOMException("denied", "SecurityError"); return get.call(this, k); };
    S.setItem = function (k, v) { if (nav(k)) { f.writes++; if (f.mode.throwWrite) throw new DOMException("quota", "QuotaExceededError"); if (f.mode.dropWrite) return; f.wrote = true; } return set.call(this, k, v); };
    S.removeItem = function (k) { if (nav(k)) { f.writes++; if (f.mode.throwWrite) throw new DOMException("denied", "SecurityError"); if (f.mode.dropWrite) return; f.wrote = true; } return rem.call(this, k); };
    History.prototype.back = function () { if (f.trapBack) { f.backs++; return; } return back.call(this); };
  });
}
const fault = (p: Page, m: Fault) => p.evaluate((x) => { const f = (window as any).__f; f.mode = x; f.wrote = false; }, m);
const writes = (p: Page) => p.evaluate(() => (window as any).__f.writes as number);
const stored = (p: Page) => p.evaluate((k) => (window as any).__rawNow(k) as string | null, KEY);
const val = (ids: string[]) => JSON.stringify({ v: 1, pinned: ids });
const WITH_READINESS = val(["plan", "run", "displays", "readiness", "settings"]);
const WITH_HELP = val(["plan", "run", "displays", "help", "settings"]);
const panel = (p: Page) => p.locator("[data-navigation-prefs]");
const review = (p: Page) => panel(p).locator("[data-nav-unconfirmed]");
const save = (p: Page) => p.getByRole("button", { name: "Save navigation" });
const recheck = (p: Page) => panel(p).locator("[data-nav-recheck]");
const storedButton = (p: Page) => panel(p).locator("[data-nav-use-saved]");
const keepMine = (p: Page) => panel(p).locator("[data-nav-keep-mine]");
const preventsUnload = (p: Page) => p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
async function ready(cfg: Record<string, unknown> = {}) { const p = await open(cfg); await instrument(p); await goTo(p, "Navigation"); await panel(p).waitFor(); return p; }
/** Select Readiness, let the native set happen, then deny the read-back. */
async function writtenButUnverified(p: Page) {
  await box(p, /Readiness/).check(); await fault(p, { denyReadAfterWrite: true }); await save(p).click();
  await expect(panel(p).locator("[data-nav-note='error']")).toContainText("may or may not have been stored");
  expect(await stored(p)).toBe(WITH_READINESS);
}
/** The shared sign-out question must say "unconfirmed" (never "not saved or kept anywhere"); Keep closes it. */
async function asksUnknown(p: Page, how: "keep" | "escape" | "backdrop" = "keep") {
  await menuSignOut(p); await expect(question(p)).toBeVisible();
  await expect(question(p)).toContainText("A save has no confirmed outcome yet. It may or may not have been applied.");
  await expect(question(p)).not.toContainText(/not saved or kept anywhere|unsaved changes|Nothing has been sent/);
  expect(await calls(p)).toEqual([]);
  if (how === "keep") await question(p).getByRole("button", { name: "Keep editing" }).click(); else if (how === "escape") await p.keyboard.press("Escape"); else await p.mouse.click(4, 4);
  await expect(question(p)).toHaveCount(0); expect(await calls(p)).toEqual([]);
}
async function asksUnsaved(p: Page) {
  await menuSignOut(p); await expect(question(p)).toContainText("not saved or kept anywhere"); await expect(question(p)).not.toContainText("no confirmed outcome");
  await question(p).getByRole("button", { name: "Keep editing" }).click(); await expect(question(p)).toHaveCount(0); expect(await calls(p)).toEqual([]);
}

describe("R1 an unconfirmed Save stays unconfirmed", () => {
  it("set succeeded, read-back failed: the value is stored, the shared question says unknown through Keep, Escape, backdrop, section browsing and further editing (even back to the starting selection); no extra write", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await writtenButUnverified(p);
    for (const how of ["keep", "escape", "backdrop"] as const) await asksUnknown(p, how);
    await goTo(p, "Event Details"); await goTo(p, "Navigation"); await asksUnknown(p);
    await fault(p, {}); await recheck(p).click();
    await box(p, /Brief/).check(); await asksUnknown(p);
    await box(p, /Brief/).uncheck(); await box(p, /Readiness/).uncheck(); // exactly where editing started
    await expect(p.locator("[data-nav-prefs-dirty]")).toHaveText("Save not confirmed");
    await expect(p.locator("#nav-prefs-preview-h")).toContainText("save not confirmed");
    await expect(panel(p)).not.toContainText("Not saved yet");
    await asksUnknown(p); expect(await preventsUnload(p)).toBe(true);
    expect(await writes(p)).toBe(1); expect(await stored(p)).toBe(WITH_READINESS);
    await close(p);
  });
  it("default selection (a remove) succeeded, read-back failed: nothing is stored, the question says unknown; Recheck matches and using what is stored is read-only; then sign-out needs no question", async (ctx) => {
    SKIP(ctx);
    const p = await ready({ stored: { [KEY]: WITH_HELP } });
    await p.getByRole("button", { name: "Reset selection to defaults" }).click(); await fault(p, { denyReadAfterWrite: true }); await save(p).click();
    await expect(panel(p).locator("[data-nav-note='error']")).toContainText("may or may not have been stored");
    expect(await stored(p)).toBe(null); await asksUnknown(p);
    await fault(p, {}); await recheck(p).click();
    await expect(review(p)).toHaveAttribute("data-nav-unconfirmed", "matches");
    await expect(review(p)).toContainText("Stored now: no saved shortcuts, so the four defaults apply"); await expect(review(p)).toContainText("That is the selection you tried to save.");
    await expect(review(p)).not.toContainText("another tab"); await expect(keepMine(p)).toHaveCount(0);
    await recheck(p).click(); await asksUnknown(p); // looking does not settle it
    await storedButton(p).click(); await expect(review(p)).toHaveCount(0);
    expect(await writes(p)).toBe(1); expect(await stored(p)).toBe(null); expect(await preventsUnload(p)).toBe(false);
    await menuSignOut(p); await expect(question(p)).toHaveCount(0); await expect.poll(async () => (await calls(p)).length).toBe(1);
    await close(p);
  });
  it("a write that threw or was silently dropped: unknown (a storage call was made), a read finds something else, the draft is kept, and only a verified Save or a deliberate choice ends it", async (ctx) => {
    SKIP(ctx);
    for (const m of [{ throwWrite: true }, { dropWrite: true }] as Fault[]) {
      const p = await ready(); await box(p, /Readiness/).check(); await fault(p, m); await save(p).click();
      expect(await stored(p)).toBe(null); await asksUnknown(p);
      await expect(review(p)).toHaveAttribute("data-nav-unconfirmed", "differs");
      await expect(review(p)).toContainText("That is not the selection you tried to save"); await expect(box(p, /Readiness/)).toBeChecked();
      await recheck(p).click(); expect(await writes(p)).toBe(1);
      await fault(p, {}); await save(p).click(); // a separate, deliberate Save, verified this time
      await expect(panel(p).getByRole("status")).toContainText("Saved."); await expect(review(p)).toHaveCount(0);
      expect(await writes(p)).toBe(2); expect(await stored(p)).toBe(WITH_READINESS); expect(await preventsUnload(p)).toBe(false);
      await close(p);
    }
  });
  it("controls with NO storage call (read denied just before Save; value changed just before Save) and a never-attempted draft stay ordinary unsaved work", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await box(p, /Readiness/).check(); await asksUnsaved(p);
    await fault(p, { readDenied: true }); await save(p).click();
    await expect(panel(p).locator("[data-nav-note='error']")).toContainText("nothing was written");
    await expect(review(p)).toHaveCount(0); await asksUnsaved(p); expect(await writes(p)).toBe(0);
    await close(p);
    const c = await ready(); await box(c, /Readiness/).check(); await c.evaluate(([k, v]) => (window as any).__peerQuiet(k, v), [KEY, WITH_HELP]); await save(c).click();
    await expect(panel(c).locator("[data-nav-note='notice']")).toContainText("changed just before saving, so nothing was written");
    await expect(review(c)).toHaveCount(0); await expect(panel(c).locator("[data-nav-conflict]")).toContainText("changed while you were editing");
    await asksUnsaved(c); expect(await writes(c)).toBe(0); expect(await stored(c)).toBe(WITH_HELP);
    await close(c);
  });
  it("matching write with later edits: using the stored choices says it drops the draft; Keep writes nothing and does not settle the attempt", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await writtenButUnverified(p); await fault(p, {}); await recheck(p).click();
    await expect(review(p)).toHaveAttribute("data-nav-unconfirmed", "matches"); await expect(storedButton(p)).toHaveText("Use stored choices");
    await box(p, /Brief/).check(); await expect(storedButton(p)).toHaveText("Use stored choices and drop my draft");
    await keepMine(p).click(); await expect(panel(p).locator("[data-nav-conflict]")).toHaveCount(0);
    await expect(review(p)).toBeVisible(); await expect(box(p, /Brief/)).toBeChecked(); await asksUnknown(p);
    expect(await writes(p)).toBe(1); expect(await stored(p)).toBe(WITH_READINESS);
    await p.getByRole("button", { name: "Revert to saved choices" }).click();
    await expect(review(p)).toHaveCount(0); await expect(box(p, /Brief/)).not.toBeChecked(); await expect(box(p, /Readiness/)).toBeChecked();
    expect(await writes(p)).toBe(1); expect(await preventsUnload(p)).toBe(false);
    await close(p);
  });
  it("differing value after the attempt (a real second writer): shown as what is stored, without saying who wrote it; review choices remain and write nothing", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await writtenButUnverified(p); await fault(p, {});
    await p.evaluate(([k, v]) => (window as any).__peer(k, v), [KEY, WITH_HELP]);
    await expect(review(p)).toHaveAttribute("data-nav-unconfirmed", "differs");
    await expect(review(p)).toContainText("Stored now: Plan, Run, Displays, Help, Settings"); await expect(review(p)).toContainText("not how it got there");
    await expect(review(p)).not.toContainText(/another tab|another window/);
    await expect(save(p)).toBeDisabled(); await keepMine(p).click(); await expect(save(p)).toBeEnabled();
    await asksUnknown(p); expect(await writes(p)).toBe(1); expect(await stored(p)).toBe(WITH_HELP);
    await storedButton(p).click(); await expect(box(p, /Help/)).toBeChecked(); await expect(box(p, /Readiness/)).not.toBeChecked();
    expect(await writes(p)).toBe(1); expect(await preventsUnload(p)).toBe(false);
    await close(p);
  });
  it("the unconfirmed state belongs to one account and one event: another account or event does not see it and is not asked about it", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await writtenButUnverified(p); await fault(p, {});
    await p.evaluate(() => (window as any).__sb.emit("user-bbbb"));
    await expect(review(p)).toHaveCount(0); await expect(box(p, /Readiness/)).not.toBeChecked(); expect(await preventsUnload(p)).toBe(false);
    await menuSignOut(p); await expect(question(p)).toHaveCount(0); await expect.poll(async () => (await calls(p)).length).toBe(1);
    await close(p);
    const e = await ready(); await writtenButUnverified(e); await fault(e, {});
    await e.evaluate(() => { (window as any).__eventId = "event-2"; }); await goTo(e, "Event Details"); await goTo(e, "Navigation");
    await expect(review(e)).toHaveCount(0); await expect(panel(e).locator("[data-nav-note]")).toHaveCount(0); expect(await preventsUnload(e)).toBe(false);
    await expect(box(e, /Readiness/)).toBeChecked(); expect(await stored(e)).toBe(WITH_READINESS); // the browser-local preference itself applies in every event
    await close(e);
  });
  it("another workspace also dirty or unknown: the question names the worst risk, and settling Navigation leaves the other one in force", async (ctx) => {
    SKIP(ctx);
    for (const other of ["unsaved", "unknown"] as const) {
      const p = await ready(); await writtenButUnverified(p); await fault(p, {}); await recheck(p).click();
      await p.evaluate((r) => (window as any).__setOtherRisk(r), other);
      await asksUnknown(p);
      await storedButton(p).click(); await expect(review(p)).toHaveCount(0);
      if (other === "unsaved") await asksUnsaved(p); else await asksUnknown(p);
      await close(p);
    }
    const q = await ready(); // and a real second Settings workspace
    await goTo(q, "Event Details"); const name = q.getByRole("textbox", { name: /Event name/i }).first(); await expect(name).toBeEnabled(); await name.fill("Other workspace draft");
    await goTo(q, "Navigation"); await writtenButUnverified(q); await fault(q, {}); await recheck(q).click();
    await asksUnknown(q); await storedButton(q).click(); await asksUnsaved(q);
    await goTo(q, "Event Details"); expect(await name.inputValue()).toBe("Other workspace draft");
    await close(q);
  });
  it("leave guard: Back asks the established 'unconfirmed' question; Keep stays with nothing written; Leave goes on and writes nothing", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); await writtenButUnverified(p); await fault(p, {});
    await p.evaluate(() => { (window as any).__f.trapBack = true; });
    await p.goBack();
    const d = p.getByRole("alertdialog");
    await expect(d).toContainText("Leave without saving?"); await expect(d).toContainText("no confirmed outcome yet"); await expect(d).not.toContainText("Nothing has been sent");
    await d.getByRole("button", { name: "Keep editing" }).click(); await expect(d).toHaveCount(0);
    expect(await p.evaluate(() => (window as any).__f.backs)).toBe(0); await expect(review(p)).toBeVisible();
    await p.goBack(); await d.getByRole("button", { name: "Leave" }).click();
    await expect.poll(() => p.evaluate(() => (window as any).__f.backs)).toBeGreaterThan(0);
    await expect(review(p)).toHaveCount(0); expect(await writes(p)).toBe(1); expect(await stored(p)).toBe(WITH_READINESS); expect(await calls(p)).toEqual([]);
    await close(p);
  });
  it("deliberate proceed from the unknown question: exactly one logout request, no second prompt, the stored value is left as it is", async (ctx) => {
    SKIP(ctx);
    const p = await ready(); const dialogs: string[] = []; p.on("dialog", (d) => { dialogs.push(d.type()); void d.dismiss(); });
    await writtenButUnverified(p); await fault(p, {});
    await menuSignOut(p); await expect(question(p)).toContainText("no confirmed outcome"); expect(await calls(p)).toEqual([]);
    await question(p).getByRole("button", { name: "Discard local work and sign out" }).click({ noWaitAfter: true }).catch(() => {}); // the dialog leaves with the page; outcomes are asserted below
    await expect.poll(async () => (await calls(p)).length).toBe(1); expect((await calls(p))[0].path).toBe("/api/auth/logout");
    expect(await startPage(p)).toBe(true); expect(dialogs).toEqual([]);
    expect(await p.evaluate((k) => localStorage.getItem(k), KEY)).toBe(WITH_READINESS);
    await close(p);
  });
  it("geometry of the unconfirmed review with all three choices: nothing leaves the viewport or its box, and touch targets are at least 44px", async (ctx) => {
    SKIP(ctx);
    for (const size of [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1200, height: 750 }]) for (const scale of [100, 200]) {
      const context = await browser!.newContext({ viewport: size, hasTouch: true, isMobile: true });
      const p = await context.newPage(); p.setDefaultTimeout(20_000); seen.set(p, []); await p.exposeFunction("__logoutSeen", () => {});
      await p.goto(`${base}/index.html#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa" }))}`); await p.locator("[data-shell-header]").waitFor();
      await instrument(p); await goTo(p, "Navigation"); await panel(p).waitFor();
      await writtenButUnverified(p); await fault(p, {}); await recheck(p).click(); await box(p, /Brief/).check();
      await p.evaluate((n) => { document.documentElement.style.fontSize = `${n}%`; }, scale);
      const label = `${size.width}x${size.height}@${scale}`;
      const m = await review(p).evaluate((el) => {
        const r = el.getBoundingClientRect(); const buttons = [...el.querySelectorAll("button")].map((b) => { const x = b.getBoundingClientRect(); return { l: x.left, r: x.right, h: x.height, w: x.width, clipped: b.scrollWidth - b.clientWidth }; });
        return { left: r.left, right: r.right, overflow: el.scrollWidth - el.clientWidth, vw: document.documentElement.clientWidth, buttons };
      });
      expect(m.buttons.length, label).toBe(3); expect(m.overflow, label).toBeLessThanOrEqual(1); expect(m.right, label).toBeLessThanOrEqual(m.vw + 1); expect(m.left, label).toBeGreaterThanOrEqual(-1);
      expect(await splitOf(p, ["Coordinate", "Departments", "acknowledgements,"]), "words kept whole").toEqual([]);
      for (const b of m.buttons) { expect(b.h, label).toBeGreaterThanOrEqual(43.5); expect(b.r, label).toBeLessThanOrEqual(m.right + 1); expect(b.l, label).toBeGreaterThanOrEqual(m.left - 1); expect(b.clipped, label).toBeLessThanOrEqual(1); }
      if ((size.width === 320 && scale === 200) || (size.width === 1200 && scale === 100)) { await review(p).scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(process.env.R1_SHOTS ?? prepared.dir, `unconfirmed-${label}.png`) }); }
      await context.close();
    }
  });
});
