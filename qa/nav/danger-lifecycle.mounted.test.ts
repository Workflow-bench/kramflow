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
// Settings 12 R1: M1 (nothing happens after a real unmount or an owner change) and M2 (a refused Check withdraws the
// private presentation without forgetting an unresolved request). Real hook, tracker, Settings page, Dashboard, identity
// primitive, AuthProvider and sign-out question in installed Chrome; SYNTHETIC transport.
STUBS["next/navigation"] = `window.__nav=window.__nav||{log:[]};export const useRouter=()=>({push(h){window.__nav.log.push(['push',h])},replace(h){window.__nav.log.push(['replace',h])},refresh(){window.__nav.log.push(['refresh',null])},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'owner@example.com'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
const sites: Record<string, Prepared> = {}; let browser: Browser | null = null; let skipReason: string | null = null; let server: http.Server; let base = "";
beforeAll(async () => {
  const fixture = path.join(__dirname, "danger-r1-fixture.ts");
  sites.hook = await prepare("../nav/danger-hook-entry.tsx", fixture);
  sites.settings = await prepare("../nav/entry-settings.tsx", fixture);
  sites.dash = await prepare("../nav/danger-dashboard-entry.tsx", fixture);
  const savedAuth = STUBS["@/components/auth/auth-context"]; const savedNav = STUBS["next/navigation"]; const savedSupabase = STUBS["@/lib/supabase/client"];
  STUBS["@/components/auth/auth-context"] = `export {useAuth, AuthProvider} from "${path.resolve(__dirname, "../../components/auth/auth-context.tsx")}";`;
  STUBS["@/lib/supabase/client"] = `export const supabaseBrowser=()=>({auth:{getSession:async()=>({data:{session:window.__sb.session()}}),onAuthStateChange:(cb)=>{window.__sb.callback(cb);return {data:{subscription:{unsubscribe(){}}}}}}});export const refreshRealtimeAuth=()=>{};export const realtimeReady=()=>Promise.resolve();`;
  sites.signout = await prepare("../nav/danger-signout-entry.tsx", fixture);
  STUBS["@/components/auth/auth-context"] = savedAuth; STUBS["next/navigation"] = savedNav; STUBS["@/lib/supabase/client"] = savedSupabase;
  ({ browser, skipReason } = sites.hook);
  server = http.createServer((q, r) => { const url = q.url!.split("?")[0]; if (url === "/") { r.setHeader("content-type", "text/html"); r.end("<title>start page</title>start"); return; } const [, which, ...rest] = url.split("/"); try { const f = path.join(sites[which].dir, rest.join("/")); const b = fs.readFileSync(f); r.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"); r.end(b); } catch { r.statusCode = 404; r.end(); } });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res())); base = `http://127.0.0.1:${(server.address() as any).port}`;
}, 560_000);
afterAll(async () => { for (const s of Object.values(sites)) await s?.close(); server?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function load(site: "hook" | "settings" | "dash" | "signout", cfg: Record<string, unknown> = {}, before?: (p: Page) => Promise<void>): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await context.newPage(); p.setDefaultTimeout(20_000);
  const errors: string[] = []; (p as any).__errors = errors; p.on("pageerror", (e) => errors.push(String(e)));
  await before?.(p);
  if (site !== "signout") await p.clock.install(); // the sign-out cases use real time: a faked clock also stalls the question's exit animation
  await p.goto(`${base}/${site}/index.html#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", sendMode: "hold", ...cfg }))}`);
  if (site === "settings" || site === "signout") {
    await expect(p.locator("[data-event-details]")).toHaveAttribute("data-load", "ready");
    await p.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Danger Zone", exact: true }).click();
  } else if (site === "dash") await p.getByText("Spring Gala").first().waitFor();
  else await p.locator("[data-load]").waitFor();
  return p;
}
const close = async (p: Page) => { expect((p as any).__errors).toEqual([]); await p.context().close(); };
const dlg = (p: Page) => p.getByRole("alertdialog");
const typed = (p: Page) => dlg(p).getByRole("textbox", { name: /to confirm/ });
const sends = (p: Page) => p.evaluate(() => (window as any).__d.sends.length as number);
const release = (p: Page, kind: string) => p.evaluate((k) => (window as any).__d.release.shift()(k), kind);
const releaseRead = (p: Page, mode: string) => p.evaluate((m) => (window as any).__r1.held.shift()(m), mode);
const readMode = (p: Page, mode: string | null, id = "event-1") => p.evaluate(([i, m]) => { if (m) (window as any).__r1.read[i as string] = m; else delete (window as any).__r1.read[i as string]; }, [id, mode]);
const callbacks = (p: Page) => p.evaluate(() => (window as any).__callbacks as [string, string][]);
const settle = async (p: Page) => { await p.clock.runFor(100); await p.evaluate(() => new Promise<void>((r) => queueMicrotask(r))); };
const risk = (p: Page) => p.evaluate(() => (window as any).__risk() as string);
const nav = (p: Page) => p.evaluate(() => (window as any).__nav.log as [string, string | null][]);
const moved = async (p: Page) => (await nav(p)).filter(([k]) => k !== "refresh");
const warning = (p: Page) => p.locator("[data-danger-warning]");
const notices = (p: Page) => p.locator("[data-danger-notice]");

// ---------------------------------------------------------------------------------------------------------------- M1
async function hookSend(p: Page, op: "delete" | "transfer") {
  await p.evaluate((o) => (window as any).__danger[o === "delete" ? "openDelete" : "openTransfer"]("event-1"), op);
  await expect(p.locator("[data-load]")).toHaveAttribute("data-load", "ready");
  if (op === "transfer") { await p.evaluate(() => (window as any).__danger.chooseTarget("22222222-2222-4222-8222-222222222222")); await expect(p.locator("[data-target]")).not.toHaveAttribute("data-target", ""); }
  await p.evaluate(() => (window as any).__danger.confirm("Spring Gala"));
  await expect.poll(() => sends(p)).toBe(1);
}
const unmount = async (p: Page) => { await p.evaluate(() => (window as any).__unmount()); await expect(p.getByText("Unmounted", { exact: true })).toBeVisible(); };
const ANSWERS = ["ok", "not-owner", "forbidden", "changed", "500", "bare-ok"] as const;
const expected = (op: string, answer: string): [string, string][] => (answer === "ok" ? [[op === "delete" ? "deleted" : "transferred", "event-1"]] : answer === "not-owner" || answer === "forbidden" ? [["lost", "event-1"]] : []);

describe("M1 a real unmount is silent; the same answers still work while mounted", () => {
  for (const op of ["delete", "transfer"] as const) for (const strict of [false, true]) {
    it(`${op}${strict ? " under Strict Mode" : ""}: every answer kind, mounted versus unmounted before the deadline`, async (ctx) => {
      SKIP(ctx);
      for (const answer of ANSWERS) {
        const m = await load("hook", { strict }); await hookSend(m, op); await release(m, answer);
        await expect.poll(() => callbacks(m), { message: `mounted ${answer}` }).toEqual(expected(op, answer)); await settle(m);
        expect(await callbacks(m), answer).toEqual(expected(op, answer)); await close(m);
        const u = await load("hook", { strict }); await hookSend(u, op); await unmount(u); await release(u, answer);
        await settle(u); await u.clock.fastForward(16_000); await settle(u);
        expect(await callbacks(u), `unmounted ${answer}`).toEqual([]); await close(u);
      }
    });
  }
  it("control: after the deadline, a late success reports 'late' while mounted and nothing after an unmount", async (ctx) => {
    SKIP(ctx);
    for (const gone of [false, true]) {
      const p = await load("hook"); await hookSend(p, "delete"); await p.clock.fastForward(16_000); await expect(p.locator("[data-risk]")).toHaveAttribute("data-risk", "unknown");
      if (gone) await unmount(p);
      await release(p, "ok"); await settle(p);
      expect(await callbacks(p)).toEqual(gone ? [] : [["late", "delete"]]); await close(p);
    }
  });
  it("a preview or a Check refused after unmount calls nothing", async (ctx) => {
    SKIP(ctx);
    const p = await load("hook"); await readMode(p, "hold"); await p.evaluate(() => (window as any).__danger.openDelete("event-1")); await unmount(p);
    await releaseRead(p, "403"); await settle(p); expect(await callbacks(p)).toEqual([]); await close(p);
    const c = await load("hook"); await hookSend(c, "delete"); await c.clock.fastForward(16_000); await expect(c.locator("[data-risk]")).toHaveAttribute("data-risk", "unknown");
    await readMode(c, "hold"); await c.evaluate(() => (window as any).__danger.check((window as any).__danger.attempts[0].id)); await unmount(c);
    await releaseRead(c, "403"); await settle(c); expect(await callbacks(c)).toEqual([]); await close(c);
  });
  it("Dashboard: another account and A->B->A (real identity primitive) make a held Delete silent, before and after the deadline", async (ctx) => {
    SKIP(ctx);
    for (const who of [["user-bbbb"], ["user-bbbb", "user-aaaa"]]) for (const late of [false, true]) for (const answer of ["ok", "not-owner"]) {
      const label = `${who.join(">")} late=${late} ${answer}`;
      const p = await load("dash"); await openRow(p, 0); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event" }).click(); await expect.poll(() => sends(p)).toBe(1);
      if (late) { await p.clock.fastForward(16_000); await expect(p.locator("[data-danger-notice='unknown']")).toBeVisible(); await p.keyboard.press("Escape"); }
      for (const id of who) await p.evaluate((i) => (window as any).__setUser(i), id);
      await expect(dlg(p)).toHaveCount(0); await expect(notices(p)).toHaveCount(0);
      await release(p, answer); await settle(p);
      await expect(p.getByText("Spring Gala", { exact: true }), label).toHaveCount(1);
      await expect(p.getByText("Event deleted."), label).toHaveCount(0);
      await expect(notices(p), label).toHaveCount(0); await expect(warning(p), label).toHaveCount(0);
      expect(await nav(p), label).toEqual([]); expect(await sends(p)).toBe(1);
      await close(p);
    }
  });
});
async function openRow(p: Page, index: number) {
  await p.getByRole("button", { name: /more|actions/i }).nth(index).click();
  await p.getByRole("menuitem", { name: "Delete Event" }).or(p.getByRole("button", { name: "Delete Event" })).first().click();
  await expect(dlg(p)).toBeVisible();
}

// ---------------------------------------------------------------------------------------------------------------- M2
async function unresolvedInSettings(p: Page) {
  await p.locator("[data-danger-open-delete]").click(); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event", exact: true }).click();
  await expect.poll(() => sends(p)).toBe(1);
  await p.clock.fastForward(16_000); await dlg(p).getByRole("button", { name: "Keep event", exact: true }).click();
  await expect(p.locator("[data-danger-notice='unknown']")).toContainText("Spring Gala");
}
const check = (p: Page) => p.locator("[data-danger-check]").first().click();
async function withdrawnAndUnresolved(p: Page) {
  await expect(warning(p)).toHaveCount(1);
  await expect(warning(p)).toContainText("may or may not have been applied");
  await expect(warning(p)).not.toContainText(/Spring Gala|was deleted|safe to/);
  await expect(notices(p)).toHaveCount(0);
  await expect(p.locator("[data-danger-check], [data-danger-stop]")).toHaveCount(0);
  await expect(p.locator("[data-danger-warning-stop]")).toHaveCount(1);
  expect(await risk(p)).toBe("unknown");
}

describe("M2 a refused Check withdraws the presentation without forgetting the request", () => {
  for (const status of ["401", "403", "404"]) for (const late of ["ok", "not-owner", "500"]) {
    it(`Check ${status}, then a late '${late}': name-free warning, still unknown, nothing restored, nothing resent`, async (ctx) => {
      SKIP(ctx);
      const p = await load("settings"); await unresolvedInSettings(p);
      await readMode(p, status); await check(p);
      await withdrawnAndUnresolved(p);
      await release(p, late); await settle(p);
      await expect(notices(p)).toHaveCount(0); await expect(warning(p)).toHaveCount(1); await expect(warning(p)).not.toContainText("Spring Gala");
      await expect(p.getByText("Event deleted.")).toHaveCount(0); await expect(dlg(p)).toHaveCount(0);
      expect(await moved(p)).toEqual([]); expect(await sends(p)).toBe(1);
      expect(await nav(p)).toEqual([]); // no refresh while it is unresolved: on a vanished event that would redirect and drop the warning
      await close(p);
    });
  }
  it("the withdrawn request still blocks a send if the event can be read again, and ends only by a deliberate Stop tracking", async (ctx) => {
    SKIP(ctx);
    const p = await load("settings"); await unresolvedInSettings(p); await readMode(p, "403"); await check(p); await withdrawnAndUnresolved(p);
    await readMode(p, null); await p.locator("[data-danger-open-delete]").click();
    await expect(dlg(p).locator("[data-danger-held]")).toContainText("no confirmed result"); await expect(dlg(p).getByRole("button", { name: "Delete Event", exact: true })).toBeDisabled(); await expect(typed(p)).toHaveCount(0);
    await dlg(p).getByRole("button", { name: "Keep event", exact: true }).click();
    await p.locator("[data-danger-warning-stop]").click(); await expect(dlg(p)).toContainText("cancels and undoes nothing"); await expect(dlg(p)).not.toContainText("Spring Gala");
    await dlg(p).getByRole("button", { name: "Keep the warning" }).click(); await withdrawnAndUnresolved(p);
    await p.locator("[data-danger-warning-stop]").click(); await dlg(p).getByRole("button", { name: "Stop tracking" }).click();
    await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("none"); expect(await sends(p)).toBe(1);
    await close(p);
  });
  it("other Settings work is left alone when a Danger event is withdrawn", async (ctx) => {
    SKIP(ctx);
    const p = await load("settings"); await unresolvedInSettings(p);
    const section = (n: string) => p.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: n, exact: true });
    await section("Event Details").click(); const name = p.getByLabel("Event name", { exact: true }); await name.fill("Draft kept"); await readMode(p, "403"); await check(p);
    await expect(warning(p)).toHaveCount(1); await expect(name).toHaveValue("Draft kept"); await close(p);
  });
  for (const failure of ["503", "garbage", "throw", "hang"]) {
    it(`transient control '${failure}': the same unknown notice and its name stay, the check says it could not tell, and a later read works`, async (ctx) => {
      SKIP(ctx);
      const p = await load("settings"); await unresolvedInSettings(p); await readMode(p, failure); await check(p);
      if (failure === "hang") await p.clock.fastForward(61_000);
      await expect(p.locator("[data-danger-check-note]")).toContainText("Couldn't read the current state");
      await expect(p.locator("[data-danger-notice='unknown']")).toContainText("Spring Gala"); await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("unknown");
      await readMode(p, null); await check(p); await expect(p.locator("[data-danger-check-note]")).toContainText("still finds the event");
      expect(await sends(p)).toBe(1); await close(p);
    });
  }
  it("a Check answer that arrives after withdrawal, after Stop tracking, or for another account changes nothing", async (ctx) => {
    SKIP(ctx);
    // withdrawn by a refused preview while a Check is out
    const p = await load("settings"); await unresolvedInSettings(p); await readMode(p, "hold"); await check(p);
    await readMode(p, "403"); await p.locator("[data-danger-open-transfer]").click(); await withdrawnAndUnresolved(p);
    await releaseRead(p, "ok"); await settle(p); await withdrawnAndUnresolved(p); await close(p);
    // stopped, then a refusal for the old Check
    const s = await load("settings"); await unresolvedInSettings(s); await readMode(s, "hold"); await check(s);
    await s.locator("[data-danger-stop]").click(); await dlg(s).getByRole("button", { name: "Stop tracking" }).click();
    await readMode(s, null); await s.locator("[data-danger-open-delete]").click(); await expect(typed(s)).toBeVisible(); await typed(s).fill("Spring Gala"); await dlg(s).getByRole("button", { name: "Delete Event", exact: true }).click(); await expect.poll(() => sends(s)).toBe(2);
    await releaseRead(s, "403"); await settle(s); await expect(warning(s)).toHaveCount(0); await expect(dlg(s)).toBeVisible(); expect(await nav(s)).toEqual([]); await close(s);
    // A -> B -> A
    const a = await load("settings"); await unresolvedInSettings(a); await readMode(a, "hold"); await check(a);
    for (const id of ["user-bbbb", "user-aaaa"]) await a.evaluate((i) => (window as any).__setUser(i), id);
    await releaseRead(a, "403"); await settle(a); await expect(warning(a)).toHaveCount(0); await expect(notices(a)).toHaveCount(0); expect(await nav(a)).toEqual([]); await close(a);
  });
  it("Dashboard: losing one event leaves another event's unconfirmed request and its dialog intact", async (ctx) => {
    SKIP(ctx);
    const p = await load("dash");
    for (const [index, id, name] of [[0, "event-1", "Spring Gala"], [1, "event-2", "Autumn Fair"]] as const) {
      await p.evaluate((n) => { (window as any).__d.name = n; }, name);
      await openRow(p, index); await typed(p).fill(name); await dlg(p).getByRole("button", { name: "Delete Event" }).click(); await p.clock.fastForward(16_000);
      await expect(p.locator("[data-danger-notice='unknown']").filter({ hasText: name }), id).toBeVisible(); await p.keyboard.press("Escape"); await expect(dlg(p)).toHaveCount(0);
    }
    await openRow(p, 1); await expect(dlg(p).locator("[data-danger-held]")).toBeVisible();
    await readMode(p, "403", "event-1");
    await p.locator("[data-danger-notice='unknown']").filter({ hasText: "Spring Gala" }).locator("[data-danger-check]").dispatchEvent("click"); // the notice sits behind the other event's open dialog
    await expect(warning(p)).toHaveCount(1); await expect(warning(p)).not.toContainText("Spring Gala");
    await expect(dlg(p)).toContainText("Autumn Fair");
    await expect(p.locator("[data-danger-notice='unknown']")).toHaveCount(1); await expect(p.locator("[data-danger-notice='unknown']")).toContainText("Autumn Fair");
    await expect(p.getByText("Spring Gala", { exact: true })).toHaveCount(0);
    expect(await risk(p)).toBe("unknown"); expect(await sends(p)).toBe(2);
    await close(p);
  });
});

// ---------------------------------------------------------------------------------------------------------- sign-out
describe("the real sign-out question with an unresolved Danger request", () => {
  const seen = new WeakMap<Page, number[]>();
  const signOutPage = async () => {
    const calls: number[] = [];
    const p = await load("signout", { sendMode: "throw" }, async (page) => { await page.exposeFunction("__logoutSeen", (_path: string, sendsAtTime: number) => { calls.push(sendsAtTime); }); });
    seen.set(p, calls); return p;
  };
  const menuSignOut = async (p: Page) => { const b = p.getByRole("button", { name: /^Sign out$/ }); if (!(await b.isVisible())) await p.locator("[data-account-trigger]").click(); await b.click(); };
  const question = (p: Page) => p.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
  for (const withdrawn of [false, true]) {
    it(`${withdrawn ? "withdrawn" : "shown"}: it asks as unconfirmed; Keep editing sends no logout and keeps it; proceeding claims no cancellation and resends nothing`, async (ctx) => {
      SKIP(ctx);
      const p = await signOutPage();
      await p.locator("[data-danger-open-delete]").click(); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event", exact: true }).click();
      await expect(dlg(p).locator("[data-danger-held]")).toBeVisible(); await dlg(p).getByRole("button", { name: "Keep event", exact: true }).click(); await expect(dlg(p)).toHaveCount(0);
      if (withdrawn) { await p.evaluate(() => { (window as any).__d.read = "403"; }); await check(p); await expect(warning(p)).toHaveCount(1); }
      await menuSignOut(p);
      await expect(question(p)).toContainText("A save has no confirmed outcome yet. It may or may not have been applied. Signing out does not settle, cancel or undo it.");
      await expect(question(p)).not.toContainText(/not saved or kept anywhere|Nothing has been sent|Spring Gala/);
      expect(seen.get(p)).toEqual([]);
      await question(p).getByRole("button", { name: "Keep editing" }).click(); await expect(question(p)).toHaveCount(0); expect(seen.get(p)).toEqual([]);
      if (withdrawn) await expect(warning(p)).toHaveCount(1); else await expect(p.locator("[data-danger-notice='unknown']")).toHaveCount(1);
      expect(await risk(p)).toBe("unknown"); expect(await sends(p)).toBe(1);
      await menuSignOut(p); await question(p).getByRole("button", { name: "Discard local work and sign out" }).click({ noWaitAfter: true }).catch(() => {}); // the dialog leaves with the page; outcomes are asserted below
      await expect.poll(() => seen.get(p)!.length).toBe(1);
      expect(seen.get(p)).toEqual([1]); // exactly one logout, and still only the one Delete had ever been sent
      await p.context().close();
    });
  }
});

// ------------------------------------------------------------------------------------------------------------ R1-F1
// A withdrawn request whose result is never shown keeps all its protections, whatever the tracker later learns.
const LATE = ["ok", "not-owner", "changed", "partial", "500"] as const;
const OPS = {
  delete: { open: "openDelete", confirm: "Delete Event", keep: "Keep event" },
  transfer: { open: "openTransfer", confirm: "Transfer", keep: "Keep" },
} as const;
async function withdraw(p: Page, op: "delete" | "transfer") {
  if (op === "delete") { await unresolvedInSettings(p); }
  else {
    await p.locator("[data-danger-open-transfer]").click();
    await dlg(p).getByRole("button", { name: "New owner" }).or(dlg(p).getByRole("combobox", { name: "New owner" })).first().click();
    await p.getByRole("option", { name: /Priya Nair/ }).click();
    await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Transfer", exact: true }).click();
    await expect.poll(() => sends(p)).toBe(1);
    await p.clock.fastForward(16_000); await dlg(p).getByRole("button", { name: "Keep", exact: true }).click();
  }
  await readMode(p, "403"); await check(p); await withdrawnAndUnresolved(p); await readMode(p, null);
}
/** Warning, risk, Stop tracking and the per-event send protection must all say the same thing. */
async function stillHeld(p: Page, label: string) {
  await expect(warning(p), label).toHaveCount(1); await expect(warning(p)).toContainText("may or may not have been applied"); await expect(warning(p)).not.toContainText(/Spring Gala|Priya/);
  await expect(p.locator("[data-danger-warning-stop]"), label).toHaveCount(1); await expect(warning(p).getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await expect(notices(p), label).toHaveCount(0);
  expect(await risk(p), label).toBe("unknown");
  for (const o of [OPS.delete, OPS.transfer]) {
    await p.locator(o === OPS.delete ? "[data-danger-open-delete]" : "[data-danger-open-transfer]").click();
    await expect(dlg(p).locator("[data-danger-held]"), label).toContainText("no confirmed result");
    const go = dlg(p).getByRole("button", { name: o.confirm, exact: true });
    await expect(go).toBeDisabled(); await expect(typed(p)).toHaveCount(0);
    await go.evaluate((b: HTMLButtonElement) => { b.disabled = false; b.click(); }); // a forced click sends nothing
    await dlg(p).getByRole("button", { name: o.keep, exact: true }).click(); await p.clock.runFor(500); await expect(dlg(p)).toHaveCount(0);
  }
  expect(await sends(p), label).toBe(1);
}

describe("R1-F1 a withdrawn request stays held until a deliberate end", () => {
  for (const op of ["delete", "transfer"] as const) for (const late of LATE) {
    it(`withdrawn ${op}, then late '${late}': warning, risk, Stop tracking and send protection still agree`, async (ctx) => {
      SKIP(ctx);
      const p = await load("settings"); await withdraw(p, op);
      await release(p, late); await settle(p);
      await stillHeld(p, `${op} ${late}`);
      await expect(p.getByText(/Event deleted\.|Ownership transferred/)).toHaveCount(0); expect(await nav(p)).toEqual([]);
      await close(p);
    });
  }
  it("the send guard itself refuses, not only the disabled button (the hook's confirm is called directly)", async (ctx) => {
    SKIP(ctx);
    for (const op of ["delete", "transfer"] as const) {
      const p = await load("hook"); await hookSend(p, "delete"); await p.clock.fastForward(16_000); await expect(p.locator("[data-risk]")).toHaveAttribute("data-risk", "unknown");
      await readMode(p, "403"); await p.evaluate(() => (window as any).__danger.check((window as any).__danger.attempts[0].id)); await expect(p.getByText("1 warnings")).toBeVisible();
      await release(p, "ok"); await settle(p); await readMode(p, null);
      await p.evaluate((o) => (window as any).__danger[o === "delete" ? "openDelete" : "openTransfer"]("event-1"), op);
      await expect(p.locator("[data-load]")).toHaveAttribute("data-load", "ready");
      if (op === "transfer") { await p.evaluate(() => (window as any).__danger.chooseTarget("22222222-2222-4222-8222-222222222222")); await expect(p.locator("[data-target]")).not.toHaveAttribute("data-target", ""); }
      await p.evaluate(() => (window as any).__danger.confirm("Spring Gala")); await settle(p);
      expect(await sends(p), op).toBe(1); await expect(p.locator("[data-risk]")).toHaveAttribute("data-risk", "unknown");
      await close(p);
    }
  });
  it("control: without a withdrawal, a late answer still settles and is shown", async (ctx) => {
    SKIP(ctx);
    for (const [late, phase] of [["ok", "done"], ["changed", "refused"]] as const) {
      const p = await load("settings"); await unresolvedInSettings(p); await release(p, late); await settle(p);
      await expect(p.locator(`[data-danger-notice='${phase}']`)).toContainText("Spring Gala"); await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("none");
      await close(p);
    }
  });
  it("Stop tracking ends only that withdrawn request; its answer, before or after, never touches a newer one", async (ctx) => {
    SKIP(ctx);
    for (const when of ["answer-then-stop", "stop-then-answer"] as const) {
      const p = await load("settings"); await withdraw(p, "delete");
      if (when === "answer-then-stop") { await release(p, "ok"); await settle(p); }
      await p.locator("[data-danger-warning-stop]").click(); await dlg(p).getByRole("button", { name: "Stop tracking" }).click(); await p.clock.runFor(500);
      await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("none"); expect(await sends(p)).toBe(1);
      await p.locator("[data-danger-open-delete]").click(); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event", exact: true }).click(); await expect.poll(() => sends(p)).toBe(2);
      if (when === "stop-then-answer") {
        await release(p, "not-owner"); await settle(p);
        await expect(dlg(p), when).toBeVisible(); await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("sending"); expect(await nav(p)).toEqual([]);
      }
      await release(p, "ok"); await expect.poll(async () => (await moved(p)).map((n) => n[1]), { message: when }).toEqual(["/dashboard"]);
      await close(p);
    }
  });
  it("the leave question still asks after the late result; Keep stays held", async (ctx) => {
    SKIP(ctx);
    const p = await load("settings"); await withdraw(p, "delete"); await release(p, "ok"); await settle(p);
    await p.goBack(); await p.clock.runFor(500);
    await expect(dlg(p)).toContainText("Leave without saving?"); await expect(dlg(p)).toContainText("no confirmed outcome"); await expect(dlg(p)).not.toContainText("Spring Gala");
    await dlg(p).getByRole("button", { name: "Keep editing" }).click(); await p.clock.runFor(500); await expect(warning(p)).toHaveCount(1); expect(await risk(p)).toBe("unknown");
    await close(p);
  });
  it("another account (and back) is the boundary: the held record goes with its account", async (ctx) => {
    SKIP(ctx);
    const p = await load("settings"); await withdraw(p, "delete"); await release(p, "ok"); await settle(p);
    for (const id of ["user-bbbb", "user-aaaa"]) await p.evaluate((i) => (window as any).__setUser(i), id);
    await expect(warning(p)).toHaveCount(0); expect(await risk(p)).toBe("none"); expect(await nav(p)).toEqual([]);
    await close(p);
  });
  it("Dashboard: a held event does not affect another event's delete", async (ctx) => {
    SKIP(ctx);
    const p = await load("dash");
    await openRow(p, 0); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event" }).click(); await p.clock.fastForward(16_000); await p.keyboard.press("Escape"); await p.clock.runFor(500);
    await readMode(p, "403", "event-1"); await check(p); await expect(warning(p)).toHaveCount(1);
    await release(p, "ok"); await settle(p);
    await expect(p.locator("[data-danger-warning-stop]")).toHaveCount(1); expect(await risk(p)).toBe("unknown");
    await p.evaluate(() => { (window as any).__d.name = "Autumn Fair"; (window as any).__d.mode = "ok"; });
    await openRow(p, 0); await expect(dlg(p).locator("[data-danger-held]")).toHaveCount(0); await typed(p).fill("Autumn Fair"); await dlg(p).getByRole("button", { name: "Delete Event" }).click();
    await expect.poll(() => sends(p)).toBe(2); await expect(p.getByText("Autumn Fair", { exact: true })).toHaveCount(0);
    await expect(warning(p)).toHaveCount(1); expect(await risk(p)).toBe("unknown");
    await close(p);
  });
  for (const late of ["ok", "not-owner"]) {
    it(`real sign-out question after a late '${late}': still asks as unconfirmed; Keep sends no logout and keeps the warning`, async (ctx) => {
      SKIP(ctx);
      const calls: number[] = [];
      const p = await load("signout", { sendMode: "hold" }, async (page) => { await page.exposeFunction("__logoutSeen", (_path: string, n: number) => { calls.push(n); }); });
      await p.locator("[data-danger-open-delete]").click(); await typed(p).fill("Spring Gala"); await dlg(p).getByRole("button", { name: "Delete Event", exact: true }).click();
      await expect(dlg(p).locator("[data-danger-held]")).toBeVisible({ timeout: 25_000 }); // the tracker's real 15 s deadline
      await dlg(p).getByRole("button", { name: "Keep event", exact: true }).click(); await expect(dlg(p)).toHaveCount(0);
      await p.evaluate(() => { (window as any).__d.read = "403"; }); await check(p); await expect(warning(p)).toHaveCount(1);
      await release(p, late); await p.waitForTimeout(200);
      const signOut = async () => { const b = p.getByRole("button", { name: /^Sign out$/ }); if (!(await b.isVisible())) await p.locator("[data-account-trigger]").click(); await b.click(); };
      const question = p.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
      await signOut(); await expect(question).toContainText("A save has no confirmed outcome yet"); expect(calls).toEqual([]);
      await question.getByRole("button", { name: "Keep editing" }).click(); await expect(question).toHaveCount(0); expect(calls).toEqual([]);
      await expect(p.locator("[data-danger-warning-stop]")).toHaveCount(1); expect(await risk(p)).toBe("unknown"); expect(await sends(p)).toBe(1);
      await p.context().close();
    });
  }
});
