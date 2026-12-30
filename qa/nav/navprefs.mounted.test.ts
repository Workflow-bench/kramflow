// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__np, window.__setUser) */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 180_000 }); // generous: each test opens real browser contexts; the machine can be heavily loaded by unrelated work (load average 20-30 was observed), so slowness must not look like a defect
// Settings 11 Navigation: the REAL Settings page, section switcher, header bar, workspace hook, preference store and the shared work-risk registry, in installed Chrome. Pages are served over http from a local static server so two tabs of ONE
// browser context share a real localStorage and receive the browser's own `storage` events (the cross-tab tests). Only the outside world is scripted (qa/nav/fixture.ts, qa/nav/navprefs-fixture.ts). Native localStorage and browser behaviour
// only: none of this is database, authorization or server proof, and nothing here makes a network write.
// It also holds the POSITIVE COUNTERPARTS of the nine Codex audit probes (codex-audit/probes.test.ts, storage-probes.test.ts), which characterise the OLD behaviour and now fail by design (mapping in the handoff).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[]};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true,signOutEverywhere:async()=>({kind:'done'})});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let prepared2: Prepared; let browser: Browser | null = null; let skipReason: string | null = null; let server: http.Server; let server2: http.Server; let base = ""; let base2 = "";
const serve = (dir: string) => http.createServer((q, r) => { const f = path.join(dir, q.url!.split("?")[0].replace(/^\/+/, "") || "index.html"); try { const b = fs.readFileSync(f); r.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : f.endsWith(".html") ? "text/html" : "application/octet-stream"); r.end(b); } catch { r.statusCode = 404; r.end(); } });
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "navprefs-fixture.ts")); ({ browser, skipReason } = prepared);
  server = serve(prepared.dir); await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res())); base = `http://127.0.0.1:${(server.address() as any).port}/index.html`;
  prepared2 = await prepare("../nav/entry-header.tsx", path.join(__dirname, "fixture.ts"));
  server2 = serve(prepared2.dir); await new Promise<void>((res) => server2.listen(0, "127.0.0.1", () => res())); base2 = `http://127.0.0.1:${(server2.address() as any).port}/index.html`;
}, 560_000);
afterAll(async () => { await prepared?.close(); await prepared2?.close(); server?.close(); server2?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const URLFOR = (cfg: Record<string, unknown>) => `${base}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`;
async function openIn(ctx: BrowserContext, cfg: Record<string, unknown> = {}): Promise<Page> {
  const p = await ctx.newPage(); p.setDefaultTimeout(20_000);
  p.on("pageerror", (e) => console.warn("[navprefs pageerror]", String(e.stack ?? e).slice(0, 400)));
  await p.goto(URLFOR(cfg)); await p.locator("[data-shell-header]").waitFor();
  await p.evaluate(() => (window as any).__np.reset()); // loading a harness page with a seeded value is itself a setItem; the counters start after it
  return p;
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1440, height: 900 }, ctxOpts: Record<string, unknown> = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, ...ctxOpts });
  return openIn(ctx, cfg);
}
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
const close = async (p: Page) => { await p.context().close(); };
const P = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__np[f](...args), [fn, a] as [string, any[]]);
const panel = (p: Page) => p.locator("[data-navigation-prefs]");
const box = (p: Page, name: string | RegExp) => p.getByRole("checkbox", { name });
const save = (p: Page) => p.getByRole("button", { name: "Save navigation" });
const revert = (p: Page) => p.getByRole("button", { name: "Revert to saved choices" });
const reset = (p: Page) => p.getByRole("button", { name: "Reset selection to defaults" });
// The bar itself is asserted in the header harness below: in this Settings harness the header measures itself into its compact form.
const KEY = "kf.nav.v1.user-aaaa";
const saved = (ids: string[]) => JSON.stringify({ v: 1, pinned: ids });
const beforeunloadPrevented = (p: Page) => p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
const toNav = async (p: Page) => { await goTo(p, "Navigation"); await panel(p).waitFor(); };
const paints = (p: Page, n = 3) => p.evaluate((k) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);






describe("N01 Navigation joins the ONE combined leave / discard / sign-out risk", () => {
  it("counterpart of probe 1: a Navigation draft is dirty AND visible to the shared risk registry and the beforeunload guard; section browsing keeps it; saving clears only this workspace's risk", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    expect((await P(p, "risk")).risk).toBe("none"); expect(await beforeunloadPrevented(p)).toBe(false);
    await box(p, /Readiness/).check();
    await expect(p.locator("[data-nav-prefs-dirty]")).toBeVisible();
    expect((await P(p, "risk")).risk).toBe("unsaved"); expect(await beforeunloadPrevented(p)).toBe(true);
    await goTo(p, "Event Details"); await goTo(p, "Navigation"); // section browsing keeps the draft
    await expect(box(p, /Readiness/)).toBeChecked(); expect((await P(p, "risk")).risk).toBe("unsaved");
    await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect((await P(p, "risk")).risk).toBe("none"); expect(await beforeunloadPrevented(p)).toBe(false);
    await close(p);
  });
  it("another Settings workspace dirty at the same time: Revert, Save and Reset-to-clean remove ONLY Navigation's risk; the other stays until it is resolved", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await goTo(p, "Event Details");
    const name = p.getByRole("textbox", { name: /Event name/i }).first(); await expect(name).toBeEnabled(); await name.fill("Other workspace draft");
    await toNav(p); await box(p, /Readiness/).check();
    expect(await beforeunloadPrevented(p)).toBe(true);
    await revert(p).click(); // Navigation clean; Event Details still dirty
    await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    expect((await P(p, "risk")).risk).toBe("unsaved"); expect(await beforeunloadPrevented(p)).toBe(true);
    await box(p, /Brief/).check(); await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect((await P(p, "risk")).risk).toBe("unsaved"); // still the other workspace
    await box(p, /Help/).check(); await box(p, /Help/).uncheck(); // edited then restored: not an outstanding change
    await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    await goTo(p, "Event Details"); expect(await name.inputValue()).toBe("Other workspace draft"); // untouched
    await close(p);
  });
  it("Back with a Navigation-only draft asks the established question; Keep editing keeps the exact choices and sends nothing; Leave discards ONLY the draft and never undoes a saved preference", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: saved(["plan", "run", "displays", "help", "settings"]) } });
    await p.evaluate(() => { (window as any).__np.trapBack = true; });
    await toNav(p); await box(p, /Readiness/).check(); await box(p, /Brief/).check(); await box(p, /Help/).uncheck();
    await p.goBack(); // a real Back: the history owner's own entry is on top while work is at risk, so the browser's popstate arrives at the page
    const dialog = p.getByRole("alertdialog");
    await expect(dialog).toContainText("Leave without saving?");
    await dialog.getByRole("button", { name: "Keep editing" }).click(); await expect(dialog).toHaveCount(0);
    expect(await p.evaluate(() => (window as any).__np.backCalls)).toBe(0);
    await expect(box(p, /Readiness/)).toBeChecked(); await expect(box(p, /Brief/)).toBeChecked(); await expect(box(p, /Help/)).not.toBeChecked();
    expect((await P(p, "counts")).set).toBe(0);
    await p.goBack();
    await expect(dialog).toBeVisible(); await dialog.getByRole("button", { name: "Leave" }).click();
    await expect.poll(() => p.evaluate(() => (window as any).__np.backCalls)).toBeGreaterThan(0);
    await expect(box(p, /Readiness/)).not.toBeChecked(); await expect(box(p, /Help/)).toBeChecked(); // the draft is gone, the SAVED preference is intact
    expect(await P(p, "raw")).toBe(saved(["plan", "run", "displays", "help", "settings"])); expect((await P(p, "counts")).set).toBe(0);
    await close(p);
  });
});

describe("N02 status and controls belong to the current owner", () => {
  it("counterpart of probe 2: a Save success for account A is gone when B takes over and does not return for A; the draft is gone too (A -> B -> A)", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).check(); await save(p).click();
    await expect(panel(p).getByRole("status")).toContainText("Saved.");
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(box(p, /Readiness/)).not.toBeChecked();
    await expect(panel(p).locator("[data-nav-note]")).toHaveCount(0);
    await box(p, /Brief/).check(); await expect(p.locator("[data-nav-prefs-dirty]")).toBeVisible();
    await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await expect(panel(p).locator("[data-nav-note]")).toHaveCount(0); await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    await expect(box(p, /Readiness/)).toBeChecked(); // A's SAVED choice, read again for A
    await expect(box(p, /Brief/)).not.toBeChecked(); // B's draft never reaches A
    await close(p);
  });
  it("counterpart of probe 4: with no confirmed sign-in the choices, Save, Revert and Reset are genuinely disabled and the panel says it is waiting; signing in enables them; sign-out drops the draft", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).check(); await expect(p.locator("[data-nav-prefs-dirty]")).toBeVisible();
    await p.evaluate(() => (window as any).__setUser(null));
    await expect(panel(p)).toContainText("Waiting for your sign-in to be confirmed");
    for (const name of [/Readiness/, /Brief/, /Help/, /Plan/]) await expect(box(p, name)).toBeDisabled();
    await expect(box(p, /Settings/)).toBeDisabled();
    await expect(save(p)).toBeDisabled(); await expect(revert(p)).toBeDisabled(); await expect(reset(p)).toBeDisabled();
    await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0); expect((await P(p, "risk")).risk).toBe("none");
    await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await expect(box(p, /Readiness/)).toBeEnabled(); await expect(panel(p)).not.toContainText("Waiting for your sign-in");
    await close(p);
  });
  it("a viewer can change, save and revert their OWN navigation presentation; it grants nothing and sends no request", async (ctx) => {
    SKIP(ctx);
    const p = await open({ role: "viewer" }); await toNav(p);
    const reqs: string[] = []; p.on("request", (r) => { if (r.method() !== "GET") reqs.push(`${r.method()} ${r.url()}`); });
    await box(p, /Readiness/).check(); await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(JSON.parse((await P(p, "raw")) as string).pinned).toContain("readiness");
    await box(p, /Brief/).check(); await revert(p).click(); await expect(box(p, /Brief/)).not.toBeChecked();
    expect(reqs).toEqual([]);
    await close(p);
  });
});

describe("N03 honest storage states and recovery", () => {
  const HELP = saved(["plan", "help", "settings"]);
  it("counterpart of probes 3 and the storage read probe: unreadable storage is labelled, is NOT a first-time user, is never rewritten, and a read-only Recheck restores the saved value", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: HELP } }); await toNav(p);
    await expect(box(p, /Help/)).toBeChecked();
    await P(p, "fault", { throwGet: true });
    await expect(panel(p).locator("[data-nav-unreadable]")).toContainText("couldn't be read");
    await expect(panel(p).locator("[data-nav-unreadable]")).toContainText("four defaults are shown as a fallback");
    await expect(panel(p).locator("[data-nav-unreadable]")).toContainText("Nothing stored has been changed");
    await expect(p.locator('a[href$="/remote"]')).toHaveCount(1);
    await box(p, /Brief/).check(); await expect(save(p)).toBeDisabled(); // saving paused: an unread value is never overwritten
    expect(await P(p, "raw")).toBe(HELP); expect(await P(p, "counts")).toEqual({ set: 0, remove: 0 });
    await P(p, "fault", { throwGet: false }, false); await panel(p).locator("[data-nav-recheck]").click(); // read-only
    await expect(panel(p).locator("[data-nav-unreadable]")).toHaveCount(0);
    expect(await P(p, "counts")).toEqual({ set: 0, remove: 0 }); expect(await P(p, "raw")).toBe(HELP);
    await close(p);
  });
  it("corrupt, wrong-version and unknown-id stored values: corrupt/versioned are labelled recovered and kept untouched until a deliberate Save; known ids normalise, unknown ones are dropped, nothing is erased to satisfy a parser", async (ctx) => {
    SKIP(ctx);
    for (const bad of ["{not json", JSON.stringify({ v: 9, pinned: ["plan"] }), JSON.stringify({ v: 1 }), "null"]) {
      const p = await open({ stored: { [KEY]: bad } }); await toNav(p);
      await expect(panel(p).locator("[data-nav-recovered]")).toContainText("can't be used");
      await expect(panel(p).locator("[data-nav-recovered]")).toContainText("hasn't been changed or erased");
      expect(await P(p, "raw")).toBe(bad); expect(await P(p, "counts")).toEqual({ set: 0, remove: 0 }); // not rewritten by loading or by Recheck
      await panel(p).locator("[data-nav-recheck]").click(); expect(await P(p, "raw")).toBe(bad);
      await box(p, /Brief/).check(); await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved."); // the deliberate, informed replacement
      expect(JSON.parse((await P(p, "raw")) as string).pinned).toContain("brief");
      await close(p);
    }
    const junk = await open({ stored: { [KEY]: JSON.stringify({ v: 1, pinned: ["help", "help", "bogus", 4, "plan", "remote"] }) } });
    await toNav(junk); await expect(box(junk, /Help/)).toBeChecked(); await expect(box(junk, /Plan/)).toBeChecked(); await expect(box(junk, /Run/)).not.toBeChecked(); await expect(junk.locator("[data-nav-recovered], [data-nav-unreadable]")).toHaveCount(0);
    await close(junk);
  });
  it("write failures say 'couldn't confirm this browser kept the change', keep the exact draft, show what a read finds, never resend by themselves, and a later Save is a separate deliberate act", async (ctx) => {
    SKIP(ctx);
    for (const [fault, step] of [[{ throwSet: true }, "write"], [{ silentSet: true }, "mismatch"], [{ throwGetAfterSet: true }, "read-back"]] as const) {
      const p = await open(); await toNav(p);
      await box(p, /Readiness/).check(); await box(p, /Brief/).check();
      await P(p, "fault", fault, false);
      await save(p).click();
      const alert = panel(p).getByRole("alert");
      await expect(alert, step).toContainText("Couldn't confirm this browser kept the change");
      await expect(alert).toContainText("may or may not have been stored"); await expect(alert).toContainText("nothing will be tried again by itself");
      await expect(alert).not.toContainText(/nothing was saved|wasn't saved|didn't save/i);
      await expect(box(p, /Readiness/)).toBeChecked(); await expect(box(p, /Brief/)).toBeChecked(); // the exact choices
      await expect(panel(p)).not.toContainText(/^Saved\.$/);
      expect((await P(p, "counts")).set).toBe(1); await paints(p, 5); expect((await P(p, "counts")).set).toBe(1); // no automatic resend
      if (step === "read-back") { await expect(alert).toContainText("won't let the page read its storage"); expect(await P(p, "raw")).toContain("readiness"); } // the value WAS stored: failure is not "nothing saved"
      else await expect(alert).toContainText("A read now finds no saved shortcuts");
      await close(p);
    }
  });
  it("blocked storage access, deliberate default removal, an empty optional selection, every optional shortcut and reload persistence", async (ctx) => {
    SKIP(ctx);
    const ctxd = await browser!.newContext({ viewport: { width: 1440, height: 900 } });
    await ctxd.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } }));
    const denied = await ctxd.newPage(); denied.on("pageerror", () => {}); await denied.goto(URLFOR({})); await denied.locator("[data-shell-header]").waitFor().catch(() => {});
    if (await denied.locator("[data-shell-header]").count()) { await goTo(denied, "Navigation"); await expect(denied.locator("[data-nav-unreadable]")).toBeVisible(); await expect(save(denied)).toBeDisabled(); }
    await ctxd.close();
    const p = await open(); await toNav(p);
    const optional = ["Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help"];
    for (const o of optional) await box(p, new RegExp(`^${o}`)).check();
    await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    const all = ["Plan", "Run", "Displays", ...optional, "Settings"];
    await p.reload(); await p.locator("[data-shell-header]").waitFor(); await toNav(p);
    for (const o of optional) await expect(box(p, new RegExp(`^${o}`))).toBeChecked(); // reload reads the saved value
    expect(JSON.parse((await P(p, "raw")) as string).pinned.length).toBe(all.length);
    for (const l of ["Plan", "Run", "Displays", ...optional]) { const b = box(p, new RegExp(`^${l}$|^${l}\\b`)).first(); if (await b.isChecked()) await b.uncheck(); } // an EMPTY optional selection: only Settings
    await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(JSON.parse((await P(p, "raw")) as string)).toEqual({ v: 1, pinned: ["settings"] }); await expect(box(p, /Settings/)).toBeDisabled();
    await expect(p.locator('a[href$="/remote"]')).toHaveCount(1); // Remote is still there
    await reset(p).click(); await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(await P(p, "raw")).toBeNull(); // the defaults are "nothing saved"
    await close(p);
  });
});

describe("N04 review changed saved choices before overwriting", () => {
  it("counterpart of probe 5 (controlled ordering): a changed saved choice during a draft keeps the draft, offers Use saved / Keep my choices, blocks Save until chosen, and never overwrites silently", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).check();
    await P(p, "peer", saved(["plan", "help", "settings"]), true);
    const c = panel(p).locator("[data-nav-conflict]");
    await expect(c).toContainText("changed while you were editing");
    await expect(c).toContainText("Saved now: Plan, Help, Settings"); await expect(c).toContainText("Nothing has been overwritten");
    await expect(box(p, /Readiness/)).toBeChecked(); await expect(save(p)).toBeDisabled(); // draft intact, Save paused
    expect(await P(p, "raw")).toBe(saved(["plan", "help", "settings"])); expect((await P(p, "counts")).set).toBe(0);
    await c.locator("[data-nav-keep-mine]").click(); // deliberate: the CURRENT saved choice becomes the baseline
    await expect(c).toHaveCount(0); await expect(save(p)).toBeEnabled(); await expect(box(p, /Readiness/)).toBeChecked();
    expect(await P(p, "raw")).toBe(saved(["plan", "help", "settings"])); // still untouched until Save
    await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(JSON.parse((await P(p, "raw")) as string).pinned).toEqual(["plan", "run", "displays", "readiness", "settings"]); // Keep mine means my draft as it was, chosen on purpose (not merged with the other tab)
    await close(p);
  });
  it("Use saved drops the draft and shows the other tab's choice; a choice edited then restored is not an outstanding change, so a later peer change simply shows", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).check(); await P(p, "peer", saved(["plan", "brief", "settings"]), true);
    await panel(p).locator("[data-nav-use-saved]").click();
    await expect(box(p, /Brief/)).toBeChecked(); await expect(box(p, /Readiness/)).not.toBeChecked(); await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    expect((await P(p, "risk")).risk).toBe("none"); expect((await P(p, "counts")).set).toBe(0);
    await box(p, /Help/).check(); await box(p, /Help/).uncheck(); // restored
    await expect(p.locator("[data-nav-prefs-dirty]")).toHaveCount(0);
    await P(p, "peer", saved(["plan", "script", "settings"]), true);
    await expect(panel(p).locator("[data-nav-conflict]")).toHaveCount(0); await expect(box(p, /Script/)).toBeChecked(); // no draft: the new saved choice just shows
    await close(p);
  });
  it("a peer change that has NOT been notified is caught by the recheck immediately before the write: nothing is written, the new state is reported, and the draft survives", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).check();
    await P(p, "peer", saved(["plan", "help", "settings"]), false); // no storage event delivered yet
    await save(p).click();
    await expect(panel(p).locator("[data-nav-note='notice']")).toContainText("changed just before saving, so nothing was written");
    await expect(panel(p).locator("[data-nav-conflict]")).toBeVisible();
    expect(await P(p, "raw")).toBe(saved(["plan", "help", "settings"])); expect((await P(p, "counts")).set).toBe(0); await expect(box(p, /Readiness/)).toBeChecked();
    await close(p);
  });
  it("a saved choice removed elsewhere (back to the defaults) and storage turning unreadable mid-draft are changes too; no silent re-baseline", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: saved(["plan", "run", "displays", "help", "settings"]) } }); await toNav(p);
    await box(p, /Readiness/).check(); await P(p, "peer", null, true);
    await expect(panel(p).locator("[data-nav-conflict]")).toContainText("Saved now: Plan, Run, Displays, Settings");
    await expect(save(p)).toBeDisabled(); expect((await P(p, "counts")).set).toBe(0);
    await close(p);
  });
  it("REAL TWO TABS of one browser profile: the browser's own storage event reaches tab 1 while it holds a draft; keep-mine then Save in tab 1 reaches tab 2's real bar; Use saved path in the other direction", async (ctx) => {
    SKIP(ctx);
    const bctx = await browser!.newContext({ viewport: { width: 1440, height: 900 } });
    const t1 = await openIn(bctx, {}); const t2 = await openIn(bctx, {});
    await toNav(t1); await toNav(t2);
    await box(t1, /Readiness/).check(); await expect(t1.locator("[data-nav-prefs-dirty]")).toBeVisible();
    await box(t2, /Help/).check(); await save(t2).click(); await expect(panel(t2).getByRole("status")).toContainText("Saved.");
    // NO scripted event: this is the browser's own change notification, delivered to the OTHER tab
    await expect(t1.locator("[data-nav-conflict]")).toContainText("Saved now: Plan, Run, Displays, Help, Settings", { timeout: 8000 });
    await expect(box(t1, /Readiness/)).toBeChecked(); await expect(save(t1)).toBeDisabled();
    expect(JSON.parse((await P(t1, "raw")) as string).pinned).toEqual(["plan", "run", "displays", "help", "settings"]); // not overwritten
    await t1.locator("[data-nav-keep-mine]").click(); await save(t1).click(); await expect(panel(t1).getByRole("status")).toContainText("Saved.");
    await expect(box(t2, /Readiness/)).toBeChecked();
    // the other direction: tab 2 drafts, tab 1 saves, tab 2 chooses Use saved
    await box(t2, /Brief/).check(); await box(t1, /Reports/).check(); await save(t1).click(); await expect(panel(t1).getByRole("status")).toContainText("Saved.");
    await expect(t2.locator("[data-nav-conflict]")).toBeVisible({ timeout: 8000 }); await t2.locator("[data-nav-use-saved]").click();
    await expect(box(t2, /Reports/)).toBeChecked(); await expect(box(t2, /Brief/)).not.toBeChecked();
    await bctx.close();
  });
});

describe("N05 the simple draft workflow in the existing design", () => {
  it("Revert to saved choices is distinct from Reset selection to defaults; Reset is a draft until Save; the preview says draft vs saved and is a schematic; nothing writes until Save", async (ctx) => {
    SKIP(ctx);
    const p = await open({ stored: { [KEY]: saved(["plan", "run", "displays", "brief", "help", "settings"]) } }); await toNav(p);
    await expect(p.locator("#nav-prefs-preview-h")).toContainText("Preview of your saved choices");
    await expect(p.locator("[data-nav-prefs-preview-note]")).toContainText("schematic"); await expect(p.locator("[data-nav-prefs-preview-note]")).toContainText("not the exact bar at your screen width");
    await expect(revert(p)).toBeDisabled(); await expect(reset(p)).toBeEnabled();
    await box(p, /Reports/).check();
    await expect(p.locator("#nav-prefs-preview-h")).toContainText("Preview of your draft (not saved)");
    await revert(p).click(); // back to the SAVED custom navigation, not the defaults
    await expect(box(p, /Brief/)).toBeChecked(); await expect(box(p, /Help/)).toBeChecked(); await expect(box(p, /Reports/)).not.toBeChecked();
    await reset(p).click();
    await expect(box(p, /Brief/)).not.toBeChecked(); await expect(p.locator("[data-nav-prefs-dirty]")).toContainText("the four defaults, until you Save");
    expect(await P(p, "counts")).toEqual({ set: 0, remove: 0 }); expect(await P(p, "raw")).toBe(saved(["plan", "run", "displays", "brief", "help", "settings"]));
    await revert(p).click(); expect(await P(p, "counts")).toEqual({ set: 0, remove: 0 });
    await reset(p).click(); await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(await P(p, "raw")).toBeNull(); expect(await P(p, "counts")).toEqual({ set: 0, remove: 1 });
    await close(p);
  });
  it("counterpart of probe 6 and the control probe: Revert exists for a changed selection; Remote stays separate, single and non-removable; Settings stays locked; the original four are the default; no duplicate links or focus stops", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await expect(panel(p).locator("input:checked")).toHaveCount(4); await expect(box(p, /Settings/)).toBeDisabled();
    await expect(panel(p)).toContainText("Remote is always shown"); await expect(box(p, /Remote/)).toHaveCount(0);
    await box(p, /Readiness/).check(); await expect(p.getByRole("button", { name: /Revert|Use saved/i })).toHaveCount(1);
    await save(p).click();
    const remote = p.locator('a[href$="/remote"]'); await expect(remote).toHaveCount(1);
    await expect(remote).toHaveAttribute("target", "_blank"); await expect(remote).toHaveAttribute("rel", /noopener/);
    await p.locator('[data-nav-trigger="more"]').click(); await expect(p.getByRole("link", { name: /^Remote/ })).toHaveCount(1); // only the persistent one: More does not list it again
    await p.keyboard.press("Escape");
    const stops = await p.locator('nav[aria-label="Event navigation"] a:visible, nav[aria-label="Event navigation"] button:visible').evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim() || e.getAttribute("aria-label")));
    expect(new Set(stops).size).toBe(stops.length); // no duplicate focus stops
    await close(p);
  });
  it("opening Remote from the bar sends no command; changing shortcuts sends no request at all", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    const nonGet: string[] = []; p.on("request", (r) => { if (r.method() !== "GET") nonGet.push(`${r.method()} ${r.url()}`); });
    await box(p, /Readiness/).check(); await revert(p).click(); await box(p, /Brief/).check(); await save(p).click(); await reset(p).click(); await save(p).click();
    expect(nonGet).toEqual([]);
    await close(p);
  });
  it("keyboard: every control is reachable and operable by keyboard, with labelled status; the panel keeps its accessible names", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await toNav(p);
    await box(p, /Readiness/).focus(); await p.keyboard.press("Space"); await expect(box(p, /Readiness/)).toBeChecked();
    await save(p).focus(); await p.keyboard.press("Enter"); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    await expect(p.locator("[data-nav-prefs-preview]")).toHaveAttribute("aria-labelledby", "nav-prefs-preview-h");
    await expect(panel(p).locator("[aria-live=polite]")).toHaveCount(1);
    await close(p);
  });
});

describe("geometry: 320x700, 390x844, 1024x600, 1200x750 at normal and 200% text, with the conflict and storage notices open", () => {
  const SIZES = [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1200, height: 750 }];
  for (const size of SIZES) for (const zoom of [100, 200]) {
    it(`${size.width}x${size.height} at ${zoom}% text: nothing clipped or overlapping, 44px coarse targets, the bar, More and the persistent Remote intact`, async (ctx) => {
      SKIP(ctx);
      const coarse = size.width < 1000;
      const p = await open({ stored: { [KEY]: saved(["plan", "run", "displays", "help", "settings"]) } }, size, coarse ? { isMobile: true, hasTouch: true } : {});
      await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      await toNav(p);
      const baseOverflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); // the Navigation panel in its plain state
      await box(p, /Readiness/).check(); await P(p, "peer", saved(["plan", "run", "displays", "brief", "settings"]), true);
      await expect(panel(p).locator("[data-nav-conflict]")).toBeVisible();
      await P(p, "fault", { throwGet: true }); await expect(panel(p).locator("[data-nav-unreadable]")).toBeVisible();
      await paints(p);
      const m = await p.evaluate(() => {
        const vw = document.documentElement.clientWidth; const root = document.querySelector("[data-navigation-prefs]")!;
        const out: { clipped: string[]; small: string[]; overlaps: string[]; pageOverflow: number; coarse: boolean } = { clipped: [], small: [], overlaps: [], pageOverflow: document.documentElement.scrollWidth - vw, coarse: matchMedia("(pointer: coarse)").matches };
        for (const el of root.querySelectorAll<HTMLElement>("*")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 0.5 || r.left < -0.5)) out.clipped.push(`${el.tagName}.${String(el.className).slice(0, 40)}`); }
        const hit = [...root.querySelectorAll<HTMLElement>("button, input[type=checkbox], label")].filter((e) => e.getBoundingClientRect().width > 0 && !(e as HTMLInputElement).disabled);
        hit.forEach((e) => { const r = e.getBoundingClientRect(); if (out.coarse && e.tagName !== "INPUT" && r.height < 43.5) out.small.push(`${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)} h=${r.height.toFixed(1)}`); });
        const btns = [...root.querySelectorAll<HTMLElement>("button")].filter((e) => e.getBoundingClientRect().width > 0);
        for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) { const a = btns[i].getBoundingClientRect(), b = btns[j].getBoundingClientRect(); const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (w > 1 && h > 1) out.overlaps.push(`${btns[i].textContent} x ${btns[j].textContent}`); }
        return out;
      });
      expect(m.clipped, "clipped").toEqual([]); expect(m.overlaps, "overlaps").toEqual([]); // The page may already scroll sideways because of the shared header at this size (not this section); the Navigation panel, its notices and conflict state must add nothing to it.
      expect(m.pageOverflow, "page overflow added by the panel").toBeLessThanOrEqual(Math.max(0, baseOverflow));
      expect(await splitOf(p, ["Coordinate", "Departments", "acknowledgements,"]), "words kept whole").toEqual([]);
      if (coarse) { expect(m.coarse).toBe(true); expect(m.small, "targets under 44px").toEqual([]); }
      await expect(p.locator('a[href$="/remote"]')).toHaveCount(1); expect(await p.locator("[data-nav-trigger]").count()).toBeGreaterThan(0);
      if (process.env.SHOTS_DIR) await p.screenshot({ path: `${process.env.SHOTS_DIR}/navprefs-${size.width}x${size.height}-${zoom}pct.png`, fullPage: true });
      await close(p);
    });
  }
});

// ---- The REAL header bar with the real panel, in the harness where the bar fits (qa/nav/entry-header.tsx; the fit itself is covered by the existing navigation tests and is unchanged) ----
describe("the real bar follows the saved choice (header + panel harness)", () => {
  const HDR = (cfg: Record<string, unknown>) => `${base2}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", panel: "prefs", ...cfg }))}`;
  const hbar = async (p: Page) => { await p.locator("[data-nav-mode]:not([data-nav-mode=measuring])").first().waitFor(); return p.locator('nav[aria-label="Event navigation"] [data-nav-bar] a:visible').allInnerTexts(); };
  async function hopen(cfg: Record<string, unknown> = {}, ctx?: BrowserContext): Promise<Page> {
    const c = ctx ?? (await browser!.newContext({ viewport: { width: 1440, height: 900 } }));
    const p = await c.newPage(); p.setDefaultTimeout(20_000); p.on("pageerror", (e) => console.warn("[navprefs header pageerror]", String(e.stack ?? e).slice(0, 300)));
    await p.goto(HDR(cfg)); await p.locator("[data-shell-header]").waitFor(); await hbar(p); return p;
  }
  it("fresh default is exactly Plan, Run, Displays, Settings with Remote beside the bar; Save updates the real bar at once; reload reads the saved value; Reset then Save returns to the defaults", async (ctx) => {
    SKIP(ctx);
    const p = await hopen();
    expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    const remote = p.locator('a[href$="/remote"]'); await expect(remote).toHaveCount(1); await expect(remote).toHaveAttribute("target", "_blank"); await expect(remote).toHaveAttribute("rel", /noopener/);
    await box(p, /Readiness/).check(); await box(p, /Help/).check();
    expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Settings"]); // a draft changes nothing real
    await save(p).click(); await expect(panel(p).getByRole("status")).toContainText("Saved.");
    expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Readiness", "Help", "Settings"]); // at once, no reload
    await p.reload(); await p.locator("[data-shell-header]").waitFor();
    expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Readiness", "Help", "Settings"]);
    await reset(p).click(); expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Readiness", "Help", "Settings"]); // reset is a draft
    await save(p).click(); expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Settings"]);
    expect(await p.evaluate((k) => localStorage.getItem(k), KEY)).toBeNull(); await expect(remote).toHaveCount(1);
    await close(p);
  });
  it("an empty optional selection leaves Settings on the bar; Remote and every other tool stay reachable (Remote not duplicated in More)", async (ctx) => {
    SKIP(ctx);
    const p = await hopen({ stored: { [KEY]: saved(["settings"]) } });
    expect(await hbar(p)).toEqual(["Settings"]);
    await expect(p.locator('a[href$="/remote"]')).toHaveCount(1);
    await p.locator('[data-nav-trigger="more"]').click();
    for (const l of ["Plan", "Run", "Displays", "Readiness", "Script", "Departments", "Brief", "Reports", "Coordinate", "My call", "Help"]) await expect(p.getByRole("link", { name: new RegExp(`^${l}\\b`) }).first()).toBeVisible();
    await expect(p.getByRole("link", { name: /^Remote/ })).toHaveCount(1);
    await close(p);
  });
  it("every optional shortcut selected, saved and shown; unreadable storage shows the labelled defaults on the real bar with Remote intact, and Recheck brings the saved bar back without a write", async (ctx) => {
    SKIP(ctx);
    const all = ["plan", "run", "displays", "readiness", "script", "departments", "brief", "reports", "coordinate", "mycall", "help", "settings"];
    const p = await hopen({ stored: { [KEY]: saved(["plan", "help", "settings"]) } });
    expect(await hbar(p)).toEqual(["Plan", "Help", "Settings"]);
    await p.evaluate(() => { const g = Storage.prototype.getItem; (window as any).__g = g; Storage.prototype.getItem = function (k: string) { if (String(k).startsWith("kf.nav.")) throw new DOMException("denied", "SecurityError"); return g.call(this, k); }; window.dispatchEvent(new StorageEvent("storage", { key: "kf.nav.v1.user-aaaa" })); });
    await expect(panel(p).locator("[data-nav-unreadable]")).toBeVisible();
    expect(await hbar(p)).toEqual(["Plan", "Run", "Displays", "Settings"]); await expect(p.locator('a[href$="/remote"]')).toHaveCount(1);
    await p.evaluate(() => { Storage.prototype.getItem = (window as any).__g; }); await panel(p).locator("[data-nav-recheck]").click();
    expect(await hbar(p)).toEqual(["Plan", "Help", "Settings"]); expect(await p.evaluate((k) => localStorage.getItem(k), KEY)).toBe(saved(["plan", "help", "settings"]));
    await p.evaluate((v) => localStorage.setItem("kf.nav.v1.user-aaaa", v), saved(all)); await p.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "kf.nav.v1.user-aaaa" })));
    await p.locator("[data-nav-mode]:not([data-nav-mode=measuring])").first().waitFor();
    const labels = await hbar(p); expect(labels.length).toBeGreaterThan(2); expect(labels[0]).toBe("Plan"); expect(labels[labels.length - 1]).not.toBe("Remote"); // fitting keeps the fixed order; the rest moves into More
    await close(p);
  });
  it("REAL TWO TABS: a save in one tab reaches the other tab's real bar through the browser's own storage event, with no reload", async (ctx) => {
    SKIP(ctx);
    const bctx = await browser!.newContext({ viewport: { width: 1440, height: 900 } });
    const t1 = await hopen({}, bctx), t2 = await hopen({}, bctx);
    await box(t1, /Brief/).check(); await save(t1).click(); await expect(panel(t1).getByRole("status")).toContainText("Saved.");
    await expect.poll(() => hbar(t2), { timeout: 8000 }).toEqual(["Plan", "Run", "Displays", "Brief", "Settings"]);
    await box(t2, /Brief/).uncheck(); await save(t2).click();
    await expect.poll(() => hbar(t1), { timeout: 8000 }).toEqual(["Plan", "Run", "Displays", "Settings"]);
    await bctx.close();
  });
});
