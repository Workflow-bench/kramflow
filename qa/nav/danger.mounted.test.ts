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
// Settings 12: positive counterparts of the Danger Zone audit and the new contract, in installed Chrome. SYNTHETIC transport
// (qa/nav/danger-fixture.ts); the real Settings page, Dashboard, hook, dialogs, tracker, leave guard and risk registry.
STUBS["next/navigation"] = `window.__nav=window.__nav||{log:[]};const note=(k,h)=>window.__nav.log.push({k,h,marker:!!(history.state&&history.state.kfCueEditor)});export const useRouter=()=>({push(h){note('push',h)},replace(h){note('replace',h)},refresh(){note('refresh',null)},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'owner@example.com'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let settings: Prepared; let dash: Prepared; let browser: Browser | null = null; let skipReason: string | null = null; let server: http.Server; let base = "";
beforeAll(async () => {
  settings = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "danger-fixture.ts")); ({ browser, skipReason } = settings);
  dash = await prepare("../nav/danger-dashboard-entry.tsx", path.join(__dirname, "danger-fixture.ts"));
  server = http.createServer((q, r) => { const [, which, ...rest] = q.url!.split("?")[0].split("/"); const dir = which === "dash" ? dash.dir : settings.dir; try { const f = path.join(dir, rest.join("/")); const b = fs.readFileSync(f); r.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"); r.end(b); } catch { r.statusCode = 404; r.end(); } });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res())); base = `http://127.0.0.1:${(server.address() as any).port}`;
}, 560_000);
afterAll(async () => { await settings?.close(); await dash?.close(); server?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Opts = { size?: { width: number; height: number }; touch?: boolean; where?: "settings" | "dash"; clock?: boolean; section?: boolean };
async function open(cfg: Record<string, unknown> = {}, o: Opts = {}): Promise<Page> {
  const context = await browser!.newContext({ viewport: o.size ?? { width: 1280, height: 800 }, ...(o.touch ? { hasTouch: true, isMobile: true } : {}) });
  const p = await context.newPage(); p.setDefaultTimeout(20_000);
  const errors: string[] = []; (p as any).__errors = errors;
  p.on("pageerror", (e) => errors.push(String(e)));
  if (o.clock) await p.clock.install();
  await p.goto(`${base}/${o.where ?? "settings"}/index.html#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  if ((o.where ?? "settings") === "settings") {
    await expect(p.locator("[data-event-details]")).toHaveAttribute("data-load", "ready");
    if (o.section !== false) await goTo(p, "Danger Zone");
  } else await p.getByText("Spring Gala").first().waitFor();
  return p;
}
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
const close = async (p: Page) => { expect((p as any).__errors).toEqual([]); await p.context().close(); };
const dlg = (p: Page) => p.getByRole("alertdialog");
const openDelete = async (p: Page) => { await p.locator("[data-danger-open-delete]").click(); await expect(dlg(p)).toBeVisible(); };
const openTransfer = async (p: Page) => { await p.locator("[data-danger-open-transfer]").click(); await expect(dlg(p)).toBeVisible(); };
const typed = (p: Page) => dlg(p).getByRole("textbox", { name: /to confirm/ });
// (a long name is shown in the body and the field label points at it)
const confirmDelete = (p: Page) => dlg(p).getByRole("button", { name: "Delete Event", exact: true });
const confirmTransfer = (p: Page) => dlg(p).getByRole("button", { name: "Transfer", exact: true });
const sends = (p: Page) => p.evaluate(() => (window as any).__d.sends as { method: string; url: string; body: any }[]);
const nav = (p: Page) => p.evaluate(() => (window as any).__nav.log as { k: string; h: string; marker: boolean }[]);
const moved = async (p: Page) => (await nav(p)).filter((n) => n.k !== "refresh");
const set = (p: Page, patch: Record<string, unknown>) => p.evaluate((x) => Object.assign((window as any).__d, x), patch);
const release = (p: Page, kind: string) => p.evaluate((k) => (window as any).__d.release.shift()(k), kind);
const notice = (p: Page, phase: string) => p.locator(`[data-danger-notice="${phase}"]`);
const risk = (p: Page) => p.evaluate(() => (window as any).__risk() as string);
const frames = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))));
async function sendDelete(p: Page, name = "Spring Gala") { await openDelete(p); await typed(p).fill(name); await confirmDelete(p).click(); }

describe("Delete event, Settings", () => {
  it("reviews a frozen preview, opens on Keep event, and typing or Enter sends nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await openDelete(p);
    await expect(dlg(p)).toContainText("Delete “Spring Gala”?");
    await expect(dlg(p).locator("[data-danger-impact]")).toContainText("Cues: 14");
    await expect(dlg(p)).toContainText("Other event records: 3"); await expect(dlg(p)).not.toContainText("Share links: 0");
    await expect(dlg(p)).toContainText("not a backup of the whole event");
    await expect(dlg(p).getByRole("button", { name: "Keep event" })).toBeFocused();
    await expect(confirmDelete(p)).toBeDisabled();
    await typed(p).fill("spring gala"); await expect(confirmDelete(p)).toBeDisabled();
    await typed(p).fill("Spring Gala"); await typed(p).press("Enter"); await frames(p);
    expect(await sends(p)).toEqual([]);
    await p.keyboard.press("Escape"); await expect(dlg(p)).toHaveCount(0); expect(await sends(p)).toEqual([]);
    await openDelete(p); await expect(typed(p)).toHaveValue(""); // a reopened confirmation starts empty
    await close(p);
  });
  it("one bound request even on a double click; a matching acknowledgement leaves once, after the guard gave back its history entry", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await openDelete(p); await typed(p).fill("Spring Gala");
    await confirmDelete(p).evaluate((b: HTMLElement) => { b.click(); b.click(); });
    await expect.poll(async () => (await moved(p)).length).toBe(1);
    expect(await moved(p)).toEqual([{ k: "replace", h: "/dashboard", marker: false }]);
    const s = await sends(p); expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ method: "DELETE", url: "/api/events/event-1" });
    expect(s[0].body).toMatchObject({ eventId: "event-1", confirmName: "Spring Gala", baseline: "a".repeat(32) });
    expect(s[0].body.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await risk(p)).toBe("none");
    await close(p);
  });
  it.each(["ok-false", "bare-ok", "wrong-event", "wrong-op", "contradiction", "partial", "html", "500", "throw"])("%s is not success: no navigation, an unconfirmed notice that survives Escape and section browsing, and no second send", async (mode) => {
    if (skipReason) return;
    const p = await open({ sendMode: mode }); await sendDelete(p);
    await expect(dlg(p).locator("[data-danger-held]")).toContainText("no confirmed result");
    await expect(confirmDelete(p)).toBeDisabled(); await expect(typed(p)).toHaveCount(0);
    await p.keyboard.press("Escape"); await expect(dlg(p)).toHaveCount(0);
    await expect(notice(p, "unknown")).toContainText("Delete “Spring Gala”");
    await goTo(p, "Event Details"); await expect(notice(p, "unknown")).toBeVisible(); await goTo(p, "Danger Zone");
    expect(await risk(p)).toBe("unknown");
    await openDelete(p); await expect(dlg(p).locator("[data-danger-held]")).toBeVisible(); await expect(confirmDelete(p)).toBeDisabled();
    await dlg(p).getByRole("button", { name: "Keep event" }).click();
    await openTransfer(p); await expect(confirmTransfer(p)).toBeDisabled(); await dlg(p).getByRole("button", { name: "Keep", exact: true }).click();
    expect(await sends(p)).toHaveLength(1); expect(await moved(p)).toEqual([]);
    await close(p);
  });
  it("a send that never answers is locked only until the deadline, then can be closed; the request lock stays", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "hang" }, { clock: true }); await sendDelete(p);
    await expect(dlg(p).getByRole("button", { name: "Keep event" })).toBeDisabled(); expect(await risk(p)).toBe("sending");
    await p.clock.fastForward(16_000);
    await expect(dlg(p).getByRole("button", { name: "Keep event" })).toBeEnabled();
    await p.mouse.click(4, 4); await expect(dlg(p)).toHaveCount(0);
    await expect(notice(p, "unknown")).toContainText("No answer from the server in time");
    expect(await sends(p)).toHaveLength(1);
    await close(p);
  });
  it("Check is read-only and claims no cause; Stop tracking asks first", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "throw" }); await sendDelete(p); await p.keyboard.press("Escape");
    await p.locator("[data-danger-check]").click();
    await expect(p.locator("[data-danger-check-note]")).toContainText("still finds the event");
    await expect(p.getByText(/safe to try again|was deleted\b/i)).toHaveCount(0);
    await p.locator("[data-danger-stop]").click(); await expect(dlg(p)).toContainText("may or may not have been deleted");
    await dlg(p).getByRole("button", { name: "Keep the notice" }).click(); await expect(notice(p, "unknown")).toBeVisible();
    await p.locator("[data-danger-stop]").click(); await dlg(p).getByRole("button", { name: "Stop tracking" }).click();
    await expect(p.locator("[data-danger-notice]")).toHaveCount(0);
    expect(await sends(p)).toHaveLength(1); expect(await moved(p)).toEqual([]); expect(await risk(p)).toBe("none");
    await close(p);
  });
  it("a Check that finds no event withdraws the name and actions and claims no cause (R1)", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "throw" }); await sendDelete(p); await p.keyboard.press("Escape");
    await set(p, { read: "404" }); await p.locator("[data-danger-check]").click();
    await expect(p.locator("[data-danger-warning]")).toContainText("may or may not have been applied"); await expect(p.locator("[data-danger-warning]")).not.toContainText("Spring Gala");
    await expect(p.locator("[data-danger-notice]")).toHaveCount(0); await expect(p.getByText(/safe to try again|was deleted\b/i)).toHaveCount(0);
    expect(await sends(p)).toHaveLength(1); expect(await nav(p)).toEqual([]); expect(await risk(p)).toBe("unknown");
    await close(p);
  });
  it("a late confirmation after the deadline moves nobody and closes no newer dialog; leaving is the person's choice", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "hold" }, { clock: true }); await sendDelete(p); await p.clock.fastForward(16_000);
    await expect(notice(p, "unknown")).toBeVisible(); await p.keyboard.press("Escape");
    await openTransfer(p);
    await release(p, "ok");
    await expect(notice(p, "done")).toContainText("confirmed");
    await expect(dlg(p)).toContainText("Transfer ownership"); expect(await moved(p)).toEqual([]);
    await p.keyboard.press("Escape"); await p.locator("[data-danger-leave]").click();
    expect((await moved(p)).map((n) => n.h)).toEqual(["/dashboard"]);
    await close(p);
  });
  it("another account, A->B->A, or another event: the old answer is silent and the old dialog and notices are gone", async (ctx) => {
    SKIP(ctx);
    for (const path_ of ["b", "aba", "event"] as const) {
      const p = await open({ sendMode: "hold" }); await sendDelete(p);
      if (path_ === "event") { await p.evaluate(() => { (window as any).__eventId = "event-2"; }); await p.evaluate(() => (window as any).__setUser("user-aaaa")); await p.keyboard.press("Tab"); await p.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Navigation" }).dispatchEvent("click"); }
      else { await p.evaluate(() => (window as any).__setUser("user-bbbb")); if (path_ === "aba") await p.evaluate(() => (window as any).__setUser("user-aaaa")); }
      await expect(dlg(p)).toHaveCount(0);
      await release(p, "ok"); await frames(p); await frames(p);
      expect(await moved(p), path_).toEqual([]);
      await expect(p.locator("[data-danger-notice]"), path_).toHaveCount(0);
      await expect(p.getByText("Event deleted."), path_).toHaveCount(0);
      await close(p);
    }
  });
  it("a changed or unsafe refusal writes nothing, is read again and needs a fresh confirmation; nothing resends", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "changed" }); await openDelete(p); await typed(p).fill("Spring Gala"); await set(p, { name: "Spring Gala 2" }); await confirmDelete(p).click();
    await expect(dlg(p).locator("[data-danger-refusal]")).toContainText("Nothing was deleted");
    await expect(dlg(p)).toContainText("Delete “Spring Gala 2”?"); await expect(typed(p)).toHaveValue(""); await expect(confirmDelete(p)).toBeDisabled();
    await set(p, { mode: "unsafe", blockers: ["show_live", "device_armed"] }); await typed(p).fill("Spring Gala 2"); await confirmDelete(p).click();
    await expect(dlg(p).locator("[data-danger-blocked]")).toContainText("A show is live or on hold"); await expect(dlg(p).locator("[data-danger-blocked]")).toContainText("disarm");
    await expect(typed(p)).toHaveCount(0); await expect(confirmDelete(p)).toBeDisabled();
    expect(await sends(p)).toHaveLength(2); expect(await risk(p)).toBe("none"); expect(await moved(p)).toEqual([]);
    await close(p);
  });
  it.each(["not-owner", "forbidden"])("%s: access refusal removes the event's details and leaves a name-free warning", async (mode) => {
    if (skipReason) return;
    const p = await open({ sendMode: mode, dangerName: "Secret Name" }); await sendDelete(p, "Secret Name");
    await expect(dlg(p)).toHaveCount(0);
    await expect(p.locator("[data-danger-warning]")).toBeVisible(); await expect(p.locator("[data-danger-warning]")).not.toContainText("Secret");
    await expect(p.locator("[data-danger-notice]")).toHaveCount(0);
    expect((await nav(p)).map((n) => n.k)).toEqual(["refresh"]);
    await close(p);
  });
  it("an unreadable, invalid, refused or switched-off preview offers no confirmation at all (never a fallback word)", async (ctx) => {
    SKIP(ctx);
    for (const read of ["503", "garbage", "disabled"]) {
      const p = await open({ readMode: read }); await openDelete(p);
      await expect(dlg(p).locator("[data-danger-failed]"), read).toBeVisible();
      await expect(typed(p)).toHaveCount(0); await expect(confirmDelete(p)).toBeDisabled(); await expect(dlg(p)).not.toContainText(/type “?delete/i);
      await expect(dlg(p).locator("[data-danger-reread]")).toHaveCount(read === "disabled" ? 0 : 1);
      if (read === "503") { await set(p, { read: "ok" }); await dlg(p).locator("[data-danger-reread]").click(); await expect(typed(p)).toBeVisible(); }
      expect(await sends(p)).toEqual([]); await close(p);
    }
    const h = await open({ readMode: "hang" }, { clock: true }); await openDelete(h);
    await expect(dlg(h).locator("[data-danger-loading]")).toBeVisible(); await h.clock.fastForward(61_000);
    await expect(dlg(h).locator("[data-danger-failed]")).toContainText("No answer in time"); await close(h);
    const g = await open({ readMode: "404", dangerName: "Secret Name" }); await g.locator("[data-danger-open-delete]").click();
    await expect(g.locator("[data-danger-warning]")).not.toContainText("Secret"); await expect(dlg(g)).toHaveCount(0); await close(g);
  });
  it("a preview that answers after its dialog was closed or replaced changes nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open({ readMode: "hold" }); await openDelete(p); await p.keyboard.press("Escape"); await expect(dlg(p)).toHaveCount(0);
    await p.evaluate(() => (window as any).__d.releaseRead.shift()()); await frames(p);
    await expect(dlg(p)).toHaveCount(0);
    await close(p);
  });
  it("other unsaved work on the page blocks the send and is kept", async (ctx) => {
    SKIP(ctx);
    const p = await open({}, { section: false });
    await p.getByLabel("Event name", { exact: true }).fill("Typed but not saved"); await goTo(p, "Danger Zone"); await openDelete(p);
    await expect(dlg(p).locator("[data-danger-held]")).toContainText("aren't saved");
    await expect(confirmDelete(p)).toBeDisabled(); await expect(typed(p)).toHaveCount(0);
    await dlg(p).getByRole("button", { name: "Keep event" }).click(); await goTo(p, "Event Details");
    await expect(p.getByLabel("Event name", { exact: true })).toHaveValue("Typed but not saved");
    expect(await sends(p)).toEqual([]);
    await close(p);
  });
  it("Back with an unconfirmed result asks the established question; Keep stays", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "throw" }); await sendDelete(p); await p.keyboard.press("Escape");
    await p.goBack();
    await expect(dlg(p)).toContainText("Leave without saving?"); await expect(dlg(p)).toContainText("no confirmed outcome");
    await dlg(p).getByRole("button", { name: "Keep editing" }).click(); await expect(notice(p, "unknown")).toBeVisible();
    await close(p);
  });
});

describe("Transfer ownership, Settings", () => {
  const choose = async (p: Page) => { await dlg(p).getByRole("button", { name: "New owner" }).click().catch(async () => { await dlg(p).getByRole("combobox", { name: "New owner" }).click(); }); await p.getByRole("option", { name: /Priya Nair/ }).click(); };
  it("shows the exact target and effects, needs the typed name, sends one bound request and removes owner controls", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await openTransfer(p);
    await expect(dlg(p).getByRole("button", { name: "Keep", exact: true })).toBeFocused();
    await expect(confirmTransfer(p)).toBeDisabled(); await choose(p);
    await expect(dlg(p).locator("[data-danger-transfer-impact]")).toContainText("priya@example.invalid"); await expect(dlg(p)).toContainText("You become an editor");
    await expect(confirmTransfer(p)).toBeDisabled(); await typed(p).fill("Spring Gala"); expect(await sends(p)).toEqual([]);
    await confirmTransfer(p).click();
    await expect(p.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Danger Zone" })).toHaveCount(0);
    const s = await sends(p); expect(s).toHaveLength(1); expect(s[0]).toMatchObject({ method: "POST", url: "/api/events/event-1/transfer-owner" });
    expect(s[0].body).toMatchObject({ eventId: "event-1", toUserId: "22222222-2222-4222-8222-222222222222", confirmName: "Spring Gala", targetBaseline: "c".repeat(32) });
    expect((await nav(p)).map((n) => n.k)).toEqual(["refresh"]);
    await close(p);
  });
  it("nobody eligible offers Collaborators; no owner email and unreadable roster each say so and send nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open({ members: [] }); await openTransfer(p); await expect(dlg(p).locator("[data-danger-nobody]")).toContainText("accepted an invitation");
    await dlg(p).getByRole("button", { name: "Open Collaborators" }).click(); await expect(dlg(p)).toHaveCount(0);
    await expect(p.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Collaborators" })).toHaveAttribute("aria-current", "true"); await close(p);
    const n = await open({ noOwnerEmail: true }); await openTransfer(n); await expect(dlg(n).locator("[data-danger-noemail]")).toBeVisible(); await expect(confirmTransfer(n)).toBeDisabled(); await close(n);
    const f = await open({ readMode: "503" }); await openTransfer(f); await expect(dlg(f).locator("[data-danger-failed]")).toBeVisible(); await expect(dlg(f)).not.toContainText("Nobody can take over"); expect(await sends(f)).toEqual([]); await close(f);
  });
  it("a changed member is re-read and must be chosen again; an unreadable acknowledgement is unknown and keeps controls", async (ctx) => {
    SKIP(ctx);
    const p = await open({ sendMode: "changed" }); await openTransfer(p); await choose(p); await typed(p).fill("Spring Gala"); await confirmTransfer(p).click();
    await expect(dlg(p).locator("[data-danger-refusal]")).toBeVisible(); await expect(confirmTransfer(p)).toBeDisabled(); await expect(typed(p)).toHaveCount(0);
    await set(p, { mode: "bare-ok" }); await choose(p); await typed(p).fill("Spring Gala"); await confirmTransfer(p).click();
    await expect(dlg(p).locator("[data-danger-held]")).toContainText("no confirmed result"); await p.keyboard.press("Escape");
    await expect(notice(p, "unknown")).toContainText("Transfer “Spring Gala” to priya@example.invalid");
    await expect(p.locator("[data-danger-open-delete]")).toBeVisible(); expect(await sends(p)).toHaveLength(2);
    await close(p);
  });
});

describe("Dashboard uses the same lifecycle", () => {
  const openFromRow = async (p: Page) => { await p.getByRole("button", { name: /more|actions/i }).first().click(); await p.getByRole("menuitem", { name: "Delete Event" }).or(p.getByRole("button", { name: "Delete Event" })).first().click(); await expect(dlg(p)).toBeVisible(); };
  it("removes the row only on a bound acknowledgement", async (ctx) => {
    SKIP(ctx);
    const p = await open({}, { where: "dash" }); await openFromRow(p); await typed(p).fill("Spring Gala"); await confirmDelete(p).click();
    await expect(p.getByRole("heading", { name: "Spring Gala" }).or(p.getByText("Spring Gala", { exact: true }))).toHaveCount(0);
    await expect(p.getByText("Autumn Fair").first()).toBeVisible(); expect(await sends(p)).toHaveLength(1);
    await close(p);
  });
  it("ok:false and a missing acknowledgement keep the row and an unconfirmed notice; a late confirmation removes the row", async (ctx) => {
    SKIP(ctx);
    for (const mode of ["ok-false", "bare-ok"]) {
      const p = await open({ sendMode: mode }, { where: "dash" }); await openFromRow(p); await typed(p).fill("Spring Gala"); await confirmDelete(p).click();
      await expect(dlg(p).locator("[data-danger-held]")).toBeVisible(); await p.keyboard.press("Escape");
      await expect(notice(p, "unknown")).toBeVisible(); await expect(p.getByText("Spring Gala").first()).toBeVisible(); expect(await risk(p)).toBe("unknown");
      await close(p);
    }
    const l = await open({ sendMode: "hold" }, { where: "dash", clock: true }); await openFromRow(l); await typed(l).fill("Spring Gala"); await confirmDelete(l).click();
    await l.clock.fastForward(16_000); await expect(notice(l, "unknown")).toBeVisible(); await l.keyboard.press("Escape");
    await release(l, "ok"); await expect(notice(l, "done")).toBeVisible();
    await expect(l.getByText("Spring Gala", { exact: true })).toHaveCount(0); await expect(l.getByText("Autumn Fair").first()).toBeVisible();
    await close(l);
  });
});

describe("geometry with a long unbroken name", () => {
  const LONG = "Annual_" + "UnbrokenEventName".repeat(5) + " Gala and Awards Evening";
  for (const size of [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1280, height: 800 }]) for (const zoom of [100, 200]) {
    it(`${size.width}x${size.height} at ${zoom}% text: both dialogs stay in the viewport, actions reachable, touch targets 44px`, async (ctx) => {
      SKIP(ctx);
      const touch = size.width < 500;
      const p = await open({ dangerName: LONG, sendMode: "throw" }, { size, touch });
      await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      const measure = () => dlg(p).evaluate((el) => {
        const r = el.getBoundingClientRect(); const body = el.querySelector("[data-confirm-body]")!;
        return { l: r.left, r: r.right, t: r.top, b: r.bottom, vw: document.documentElement.clientWidth, vh: window.innerHeight, sideways: body.scrollWidth - body.clientWidth, body: body.clientHeight,
          actions: [...el.lastElementChild!.querySelectorAll("button")].map((x) => { const y = x.getBoundingClientRect(); return { t: y.top, b: y.bottom, h: y.height, l: y.left, r: y.right }; }) };
      });
      for (const which of ["delete", "transfer"] as const) {
        if (which === "delete") { await openDelete(p); await expect(typed(p)).toBeVisible(); } else { await openTransfer(p); await expect(dlg(p).getByText("New owner", { exact: true })).toBeVisible(); }
        await p.waitForTimeout(350); // the dialog's own entrance animation
        const m = await measure(); const label = `${which} ${size.width}x${size.height}@${zoom}`;
        expect(m.l, label).toBeGreaterThanOrEqual(-1); expect(m.r, label).toBeLessThanOrEqual(m.vw + 1); expect(m.t, label).toBeGreaterThanOrEqual(-1); expect(m.b, label).toBeLessThanOrEqual(m.vh + 1);
        expect(m.body, label).toBeGreaterThanOrEqual(80); // room left to scroll the explanation and the field
        console.info(`[dialog body px] ${label}: ${m.body}`);
        expect(m.sideways, label).toBeLessThanOrEqual(1); expect(m.actions, label).toHaveLength(2);
        for (const a of m.actions) { expect(a.b, label).toBeLessThanOrEqual(m.vh + 1); expect(a.l, label).toBeGreaterThanOrEqual(m.l - 1); expect(a.r, label).toBeLessThanOrEqual(m.r + 1); if (touch) expect(a.h, label).toBeGreaterThanOrEqual(43.5); }
        if (process.env.DANGER_SHOTS && ((size.width === 320 && zoom === 200) || (size.width === 390 && zoom === 100) || (size.width === 1280 && zoom === 100))) await p.screenshot({ path: path.join(process.env.DANGER_SHOTS, `fixture-${which}-${size.width}x${size.height}@${zoom}.png`) });
        await p.keyboard.press("Escape"); await expect(dlg(p)).toHaveCount(0);
      }
      await close(p);
    });
  }
});
