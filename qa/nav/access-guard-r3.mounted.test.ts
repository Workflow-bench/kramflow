// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi, expect as V } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 180_000 });
// R3: positive evidence for review findings H1-H3 of lib/event-access.tsx (the reviewer's counterexamples stay separate and
// unchanged in codex-review-r1/guard-residuals.test.ts). The ACTUAL guard, real session identity primitive, real Settings page,
// Danger Zone hook, leave guard, work-risk registry and (for the sign-out case) the real AuthProvider and its question, in
// Playwright's Chromium. Transport is scripted (access-guard-fixture.ts): no server, account, event or email.
STUBS["next/navigation"] = `window.__nav=window.__nav||{log:[]};export const useRouter=()=>({push(h){window.__nav.log.push(['push',h])},replace(h){window.__nav.log.push(['replace',h])},refresh(){window.__nav.log.push(['refresh',null])},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'owner@example.com'},lock:async()=>{window.__locks=(window.__locks||0)+1;return true}});export const AuthProvider=({children})=>children;`;

const sites: Record<string, Prepared> = {}; let browser: Browser | null = null; let skipReason: string | null = null; let server: http.Server; let base = "";
beforeAll(async () => {
  const fixture = path.join(__dirname, "access-guard-fixture.ts");
  sites.guard = await prepare("../nav/access-guard-entry.tsx", fixture);
  const savedSb = STUBS["@/lib/supabase/client"];
  STUBS["@/lib/supabase/client"] = savedSb + "export const refreshRealtimeAuth=()=>{};"; // the entry imports the real AuthProvider module (unused unless realAuth)
  sites.settings = await prepare("../nav/access-settings-entry.tsx", fixture);
  STUBS["@/lib/supabase/client"] = savedSb;
  const savedAuth = STUBS["@/components/auth/auth-context"]; const savedSupabase = STUBS["@/lib/supabase/client"];
  STUBS["@/components/auth/auth-context"] = `export {useAuth, AuthProvider} from "${path.resolve(__dirname, "../../components/auth/auth-context.tsx")}";`;
  STUBS["@/lib/supabase/client"] = `export const supabaseBrowser=()=>({auth:{getSession:async()=>({data:{session:window.__sb.session()}}),onAuthStateChange:(cb)=>{window.__sb.callback(cb);return {data:{subscription:{unsubscribe(){}}}}}}});export const refreshRealtimeAuth=()=>{};export const realtimeReady=()=>Promise.resolve();`;
  sites.signout = await prepare("../nav/access-settings-entry.tsx", fixture);
  STUBS["@/components/auth/auth-context"] = savedAuth; STUBS["@/lib/supabase/client"] = savedSupabase;
  ({ browser, skipReason } = sites.guard);
  server = http.createServer((q, r) => { const url = q.url!.split("?")[0]; const [, which, ...rest] = url.split("/"); try { const f = path.join(sites[which].dir, rest.join("/")); const b = fs.readFileSync(f); r.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"); r.end(b); } catch { r.statusCode = 404; r.end(); } });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res())); base = `http://127.0.0.1:${(server.address() as any).port}`;
}, 560_000);
afterAll(async () => { for (const s of Object.values(sites)) await s?.close(); server?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function load(site: "guard" | "settings" | "signout", cfg: Record<string, unknown> = {}): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await context.newPage(); p.setDefaultTimeout(20_000);
  const errors: string[] = []; (p as any).__errors = errors; p.on("pageerror", (e) => errors.push(String(e)));
  if (site !== "signout") await p.clock.install(); // the sign-out case uses real time: a faked clock stalls the question's exit animation
  await p.goto(`${base}/${site}/index.html#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  if (site !== "guard") await expect(p.locator("[data-event-details]")).toHaveAttribute("data-load", "ready");
  return p;
}
const done = async (p: Page) => { V((p as any).__errors).toEqual([]); await p.context().close(); };
const g = (p: Page) => p.evaluate(() => { const x = (window as any).__g; return { probes: x.probes.length, held: x.held.length, writes: x.writes.length, aborted: x.probes.filter((r: any) => r.aborted).length }; });
const mode = (p: Page, m: string, e = "event-1") => p.evaluate(([ev, mm]) => { (window as any).__g.mode[ev] = mm; }, [e, m]);
const user = async (p: Page, id: string | null) => { await p.evaluate((x) => (window as any).__setUser(x), id); await settle(p); };
const answer = (p: Page, status: number, index = 0) => p.evaluate(([s, i]) => { const x = (window as any).__g.held.splice(i, 1)[0]; x.answer(s); }, [status, index]);
const settle = async (p: Page, ms = 50) => { await p.clock.runFor(ms); await p.evaluate(() => new Promise<void>((r) => setTimeout(r, 0))); };
const write = (p: Page, e = "event-1") => p.evaluate(async (ev) => { const r = await fetch(`/api/events/${ev}/guard-write`, { method: "POST", body: JSON.stringify({ eventId: ev }) }); return { s: r.status, j: await r.json() }; }, e);
const withdrawnFor = (p: Page, e = "event-1") => p.evaluate((ev) => (window as any).__withdrawn(ev) as boolean, e);
const view = (p: Page) => p.locator("[data-access-withdrawn=view]");
const priv = (p: Page, e = "event-1") => p.locator(`[data-private=${e}]`);
const portal = (p: Page, e = "event-1") => p.locator(`[data-portal-private=${e}]`);
const visible = async (p: Page, e = "event-1") => { await expect(priv(p, e)).toBeVisible(); await expect(view(p)).toHaveCount(0); await expect(p.locator("[data-access-checking]")).toHaveCount(0); };
const withdrawnView = async (p: Page, e = "event-1") => { await expect(view(p)).toBeVisible(); await expect(priv(p, e)).toBeHidden(); await expect(portal(p, e)).toBeHidden(); };

describe("H1: authority belongs to one never-reused generation", () => {
  for (const status of [401, 403, 404, 200]) {
    it(`A→B→A: the first A's held ${status} cannot change the newer A (positive twin of the reviewer's H1)`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await load("guard", { probe: { "event-1": "hold" } });
      await expect(priv(p)).toBeVisible(); await expect.poll(async () => (await g(p)).held).toBe(1);
      await mode(p, "ok");
      await user(p, "user-bbbb");
      await user(p, "user-aaaa");
      await visible(p); await expect(portal(p)).toBeVisible();
      await answer(p, status); await settle(p, 500);
      await visible(p); await expect(portal(p)).toBeVisible();
      V(await withdrawnFor(p)).toBe(false);
      const w = await write(p); V(w.s).toBe(200); V((await g(p)).writes).toBe(1); // a legitimate write of the newer A is not blocked
      await done(p);
    });
  }
  it("an older generation's held 200 cannot restore a newer context that was refused", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hold" } });
    await expect.poll(async () => (await g(p)).held).toBe(1);
    await mode(p, "deny"); await user(p, "user-bbbb");
    await withdrawnView(p);
    await answer(p, 200); await settle(p, 500);
    await withdrawnView(p);
    const w = await write(p); V(w).toMatchObject({ s: 403, j: { code: "access_withdrawn" } }); V((await g(p)).writes).toBe(0);
    await done(p);
  });
  it("same event, another account: A's withdrawal does not block or hide B once B's own check succeeds", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "deny" } });
    await withdrawnView(p); V(await withdrawnFor(p)).toBe(true);
    await mode(p, "ok"); await user(p, "user-bbbb");
    await visible(p); V(await withdrawnFor(p)).toBe(false);
    const w = await write(p); V(w.s).toBe(200); V((await g(p)).writes).toBe(1);
    await done(p);
  });
  it("a newly signed-in context (A → signed out → A) does not inherit the old server-rendered content until its own check succeeds", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard");
    await visible(p); await expect(portal(p)).toBeVisible();
    await mode(p, "hold");
    await user(p, null);
    await expect(p.locator("[data-access-checking]")).toBeVisible(); await expect(priv(p)).toBeHidden(); await expect(portal(p)).toBeHidden();
    await user(p, "user-aaaa");
    await expect(p.locator("[data-access-checking]")).toBeVisible(); await expect(priv(p)).toBeHidden();
    await expect.poll(async () => (await g(p)).held).toBe(2);
    await answer(p, 200, 1); await settle(p);
    await visible(p); await expect(portal(p)).toBeVisible();
    await answer(p, 404, 0); await settle(p, 500); // the signed-out context's refusal is not the new context's
    await visible(p);
    await done(p);
  });
  it("event change: the new event is its own context; the old event's late refusal and latch do not follow", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hold" } });
    await expect.poll(async () => (await g(p)).held).toBe(1);
    await p.evaluate(() => (window as any).__setEvents(["event-2"])); await settle(p);
    await visible(p, "event-2");
    await answer(p, 404); await settle(p, 500);
    await visible(p, "event-2"); V(await withdrawnFor(p, "event-1")).toBe(false);
    await mode(p, "deny", "event-2"); await p.evaluate(() => fetch("/api/events/event-2/cues/missing")); await settle(p, 200);
    await withdrawnView(p, "event-2");
    await p.evaluate(() => (window as any).__setEvents(["event-1"])); await mode(p, "ok"); await settle(p);
    await visible(p, "event-1"); V(await withdrawnFor(p, "event-1")).toBe(false); V(await withdrawnFor(p, "event-2")).toBe(false);
    await done(p);
  });
  it("unmount silences the old check and fetch observer; a remount is a fresh context", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "deny" } });
    await withdrawnView(p); V(await withdrawnFor(p)).toBe(true);
    await mode(p, "hold"); await p.evaluate(() => (window as any).__mount(false)); await settle(p);
    V(await withdrawnFor(p)).toBe(false);
    const w = await write(p); V(w.s).toBe(200); V((await g(p)).writes).toBe(1); // no stale wrapper refuses or observes it
    await mode(p, "ok"); await p.evaluate(() => (window as any).__mount(true)); await settle(p);
    await visible(p);
    // The check the old mount never got an answer for (none here: deny answered) and any held one answer into nothing.
    await done(p);
  });
  it("an unmounted mount's held refusal answers into nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hold" } });
    await expect.poll(async () => (await g(p)).held).toBe(1);
    await p.evaluate(() => (window as any).__mount(false)); await mode(p, "ok"); await p.evaluate(() => (window as any).__mount(true)); await settle(p);
    await visible(p);
    await answer(p, 403); await settle(p, 500);
    await visible(p); V(await withdrawnFor(p)).toBe(false);
    await done(p);
  });
  it("Strict Mode (setup, cleanup, setup): checks stay bounded and a real refusal still withdraws", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { strict: true });
    await visible(p); V((await g(p)).probes).toBeLessThanOrEqual(2);
    await mode(p, "deny"); await p.evaluate(() => fetch("/api/events/event-1/cues/missing")); await settle(p, 200);
    await withdrawnView(p); V(await withdrawnFor(p)).toBe(true);
    const w = await write(p); V(w.s).toBe(403); V((await g(p)).writes).toBe(0);
    await mode(p, "ok"); await user(p, "user-bbbb"); await visible(p);
    await done(p);
  });
  it("two live contexts: removing one leaves the other's valid withdrawal in place", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { events: ["event-1", "event-2"], probe: { "event-1": "deny", "event-2": "ok" } });
    await expect(view(p)).toHaveCount(1); await expect(priv(p, "event-1")).toBeHidden(); await expect(priv(p, "event-2")).toBeVisible();
    V(await withdrawnFor(p, "event-1")).toBe(true); V(await withdrawnFor(p, "event-2")).toBe(false);
    await p.evaluate(() => (window as any).__setEvents(["event-1"])); await settle(p);
    V(await withdrawnFor(p, "event-1")).toBe(true);
    V((await write(p, "event-1")).s).toBe(403);
    await done(p);
  });
});

describe("H2: bounded, non-overlapping, recoverable checks", () => {
  it("a hung first check (ignoring abort) ends at the deadline and a later confirmed refusal withdraws (positive twin of the reviewer's H2)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hang" } });
    await expect.poll(async () => (await g(p)).probes).toBe(1);
    await mode(p, "deny");
    await p.evaluate(() => { (window as any).__g.writeStatus["event-1"] = 403; });
    V((await write(p)).s).toBe(403); await settle(p);
    V((await g(p)).probes).toBe(1); // no overlapping check while the first one holds the slot
    await p.clock.fastForward(10_500); await settle(p);
    await withdrawnView(p);
    const s = await g(p); V(s.probes).toBe(2); V(s.aborted).toBe(1);
    V((await write(p)).j).toMatchObject({ code: "access_withdrawn" }); V((await g(p)).writes).toBe(1); // nothing more reached the server
    await done(p);
  });
  it("a stalled body is unknown, not a refusal; the next periodic check still decides", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "stall" } });
    await expect.poll(async () => (await g(p)).probes).toBe(1);
    await p.clock.fastForward(10_500); await settle(p);
    await visible(p);
    await mode(p, "deny"); await p.clock.runFor(30_000); await settle(p);
    await withdrawnView(p);
    await done(p);
  });
  it("a network failure is unknown; the tab coming back checks again", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "throw" } });
    await settle(p, 200); await visible(p);
    await mode(p, "deny");
    await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await settle(p);
    await withdrawnView(p);
    await done(p);
  });
  it("an answer that arrives after the deadline is ignored; recovery and a later refusal still work", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hold" } });
    await expect.poll(async () => (await g(p)).held).toBe(1);
    await p.clock.fastForward(10_500); await settle(p);
    await answer(p, 404); await settle(p, 500);
    await visible(p);
    await mode(p, "ok"); await p.clock.runFor(30_000); await settle(p); await visible(p);
    await mode(p, "deny"); await p.clock.runFor(30_000); await settle(p);
    await withdrawnView(p);
    await done(p);
  });
  it("a new context whose first check hangs stays hidden (unknown), then recovers on Check again", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard");
    await visible(p);
    await mode(p, "hang"); await user(p, "user-bbbb");
    await expect(p.locator("[data-access-checking]")).toBeVisible();
    await p.clock.fastForward(10_500); await settle(p);
    await expect(p.locator("[data-access-checking]")).toBeVisible(); await expect(view(p)).toHaveCount(0); await expect(priv(p)).toBeHidden();
    await mode(p, "ok"); await p.locator("[data-access-recheck]").click(); await settle(p);
    await visible(p);
    await done(p);
  });
  it("a missing cue's 404 asks for exactly one confirming read and does not withdraw a readable event (no loop)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard");
    await settle(p, 200); const before = (await g(p)).probes;
    await p.evaluate(() => fetch("/api/events/event-1/cues/missing")); await settle(p, 500);
    V((await g(p)).probes).toBe(before + 1);
    await p.clock.runFor(5_000); await settle(p);
    V((await g(p)).probes).toBe(before + 1);
    await visible(p);
    await done(p);
  });
  it("checks never overlap: many reasons during a hung check give exactly one follow-up after the deadline", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("guard", { probe: { "event-1": "hang" } });
    await expect.poll(async () => (await g(p)).probes).toBe(1);
    for (let i = 0; i < 3; i++) await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    for (let i = 0; i < 2; i++) await p.evaluate(() => fetch("/api/events/event-1/cues/missing"));
    await settle(p, 9_000);
    V((await g(p)).probes).toBe(1);
    await mode(p, "ok"); await p.clock.runFor(2_000); await settle(p);
    V((await g(p)).probes).toBe(2);
    await visible(p);
    await done(p);
  });
});

describe("H3: a held Danger request keeps only its safe notice, not the private Settings workspace", () => {
  async function heldThenLost(p: Page, op: "delete" | "transfer") {
    const sections = p.getByRole("navigation", { name: "Settings sections" });
    // Private content exists first (positive control for every later "hidden" check).
    await expect(p.getByLabel("Event name", { exact: true })).toHaveValue("Private Gala");
    await expect(p.locator("[data-shell-header]")).toBeVisible();
    await expect(p.locator("[data-portal-private]")).toBeVisible();
    await sections.getByRole("button", { name: "Danger Zone", exact: true }).click();
    const d = p.getByRole("alertdialog");
    if (op === "delete") {
      await p.locator("[data-danger-open-delete]").click();
      await d.getByRole("textbox", { name: /to confirm/ }).fill("Private Gala");
      await d.getByRole("button", { name: "Delete Event", exact: true }).click();
    } else {
      await p.locator("[data-danger-open-transfer]").click();
      await d.getByRole("button", { name: "New owner" }).click(); await p.getByRole("option", { name: /Priya Nair/ }).click(); // the existing Danger suite's picker steps
      await d.getByRole("textbox", { name: /to confirm/ }).fill("Private Gala");
      await d.getByRole("button", { name: "Transfer", exact: true }).click();
    }
    await expect.poll(() => p.evaluate(() => (window as any).__d.sends.length)).toBe(1);
    await p.clock.fastForward(16_000);
    await d.getByRole("button", { name: op === "delete" ? "Keep event" : "Keep", exact: true }).click();
    await expect(p.locator("[data-danger-notice='unknown']")).toContainText("Private Gala"); // named while access is current
    // Another Settings draft, typed after the request was held.
    await sections.getByRole("button", { name: "Event Details", exact: true }).click();
    await p.getByLabel("Event name", { exact: true }).fill("Draft Secret Name");
    // Access goes: the event read is refused and the guard's own confirming check agrees.
    await p.evaluate(() => { (window as any).__g.mode["event-1"] = "deny"; (window as any).__r1.read["event-1"] = "403"; });
    await p.evaluate(() => fetch("/api/events/event-1/cues/missing")); await settle(p, 200);
  }
  async function onlySafeNotice(p: Page) {
    await expect(view(p)).toBeVisible();
    await expect(p.locator("[data-access-withdrawn=banner]")).toBeVisible();
    await expect(p.locator("[data-danger-warning]")).toBeVisible();
    await expect(p.locator("[data-danger-warning]")).toContainText("may or may not");
    await expect(p.locator("[data-access-outlet] [data-danger-warning]")).toHaveCount(1); // inside the access view
    for (const text of ["Private Gala", "Draft Secret Name", "Private Gala popover"]) await expect(p.getByText(text).filter({ visible: true }), text).toHaveCount(0);
    await expect(p.getByLabel("Event name", { exact: true }).filter({ visible: true })).toHaveCount(0);
    await expect(p.locator("[data-shell-header]")).toBeHidden();
    await expect(p.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
    await expect(p.locator("[data-portal-private]")).toBeHidden();
    await expect(p.locator("[data-danger-open-delete], [data-danger-open-transfer], [data-danger-notice]").filter({ visible: true })).toHaveCount(0);
    await expect(p.locator("[data-event-content=withdrawn]")).toHaveAttribute("inert", "");
    V(await p.evaluate(() => (window as any).__risk())).toBe("unknown");
  }
  for (const op of ["delete", "transfer"] as const) {
    it(`held ${op}: private headings, fields, drafts, menus and portals go; the name-free warning, its Stop tracking question and the leave question stay; nothing more is sent`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await load("settings", { sendMode: "hold", dangerName: "Private Gala", row: { name: "Private Gala" } });
      await heldThenLost(p, op);
      await onlySafeNotice(p);
      const sends = await p.evaluate(() => (window as any).__d.sends.length);
      // Stop tracking question (kept, name-free), declined: the warning stays.
      await p.locator("[data-danger-warning-stop]").click();
      await expect(p.getByRole("alertdialog")).toContainText("cancels and undoes nothing"); await expect(p.getByRole("alertdialog")).not.toContainText("Private Gala");
      await p.getByRole("button", { name: "Keep the warning", exact: true }).click();
      await expect(p.locator("[data-danger-warning]")).toBeVisible();
      // Leave question (kept): Go to your events asks first; Keep editing stays here.
      await view(p).getByRole("link", { name: "Go to your events" }).click();
      await expect(p.getByRole("alertdialog")).toContainText("may or may not have been applied");
      await p.getByRole("button", { name: "Keep editing", exact: true }).click(); await expect(view(p)).toBeVisible();
      // Sign out asks through the app's own flow (the stub records the call; the real question is covered below).
      await view(p).locator("[data-access-signout]").click(); V(await p.evaluate(() => (window as any).__locks)).toBe(1);
      // No more writes, even from a stale control or script.
      const r = await p.evaluate(async () => { const x = await fetch(`/api/events/event-1/${"danger"}`, { method: "POST", body: JSON.stringify({ eventId: "event-1" }) }); return { s: x.status, j: await x.json() }; });
      V(r).toMatchObject({ s: 403, j: { code: "access_withdrawn" } });
      V(await p.evaluate(() => (window as any).__d.sends.length)).toBe(sends);
      // A late confirmation of the earlier request restores nothing, names nothing and moves nobody.
      await p.evaluate(() => (window as any).__d.release.shift()("ok")); await settle(p, 500);
      await onlySafeNotice(p);
      V(await p.evaluate(() => (window as any).__nav.log.filter((x: any) => x[0] !== "refresh").length)).toBe(0);
      // Deliberate Stop tracking removes only the warning; the draft's own risk remains.
      await p.locator("[data-danger-warning-stop]").click(); await p.getByRole("alertdialog").getByRole("button", { name: "Stop tracking", exact: true }).click();
      await expect(p.locator("[data-danger-warning]")).toHaveCount(0);
      V(await p.evaluate(() => (window as any).__risk())).toBe("unsaved");
      await expect(p.getByText("Draft Secret Name").filter({ visible: true })).toHaveCount(0);
      await done(p);
    });
  }
  it("a later generation (another account) gets its own check and its own page; A's held notice does not carry over", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("settings", { sendMode: "hold", dangerName: "Private Gala", row: { name: "Private Gala" } });
    await heldThenLost(p, "delete");
    await onlySafeNotice(p);
    await p.evaluate(() => { (window as any).__g.mode["event-1"] = "hold"; });
    await user(p, "user-bbbb");
    await expect(p.locator("[data-access-checking]")).toBeVisible(); await expect(p.getByText("Private Gala").filter({ visible: true })).toHaveCount(0);
    await expect.poll(async () => (await g(p)).held).toBe(1);
    await answer(p, 200); await settle(p, 200);
    await expect(view(p)).toHaveCount(0); await expect(p.locator("[data-shell-header]")).toBeVisible();
    await expect(p.locator("[data-danger-warning]")).toHaveCount(0);
    await done(p);
  });
  it("no held request: a confirmed loss leaves only the access view (no private page, no kept notice)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("settings", { dangerName: "Private Gala", row: { name: "Private Gala" } });
    await expect(p.getByLabel("Event name", { exact: true })).toHaveValue("Private Gala");
    await mode(p, "deny"); await p.evaluate(() => fetch("/api/events/event-1/cues/missing")); await settle(p, 200);
    await expect(view(p)).toBeVisible(); await expect(p.locator("[data-access-withdrawn=banner]")).toHaveCount(0);
    await expect(p.getByText("Private Gala").filter({ visible: true })).toHaveCount(0); await expect(p.locator("[data-portal-private]")).toBeHidden();
    V(await p.evaluate(() => (window as any).__nav.log.length)).toBe(0); // no refresh or redirect away
    await done(p);
  });
  for (const bodyLevel of [false, true]) it(`the real sign-out question is asked from the access view while the held request is unresolved; Keep editing sends nothing${bodyLevel ? " (app rendered straight into <body>, as in production)" : ""}`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load("signout", { sendMode: "hold", dangerName: "Private Gala", row: { name: "Private Gala" }, realAuth: true, bodyLevel });
    const sections = p.getByRole("navigation", { name: "Settings sections" });
    await sections.getByRole("button", { name: "Danger Zone", exact: true }).click();
    const d = p.getByRole("alertdialog");
    await p.locator("[data-danger-open-delete]").click(); await d.getByRole("textbox", { name: /to confirm/ }).fill("Private Gala");
    await d.getByRole("button", { name: "Delete Event", exact: true }).click();
    await expect.poll(() => p.evaluate(() => (window as any).__d.sends.length)).toBe(1);
    await p.evaluate(() => { (window as any).__g.mode["event-1"] = "deny"; });
    await p.evaluate(() => fetch("/api/events/event-1/cues/missing"));
    await expect(view(p)).toBeVisible();
    await expect(p.locator("[data-access-outlet] [data-danger-warning]")).toContainText("may or may not");
    await expect(p.getByText("Private Gala").filter({ visible: true })).toHaveCount(0);
    // The leave question first (as the hosted Danger Zone run does), then Sign out.
    await view(p).getByRole("link", { name: "Go to your events" }).click();
    await expect(p.getByRole("alertdialog")).toContainText("may or may not have been applied");
    await p.getByRole("button", { name: "Keep editing", exact: true }).click(); await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await view(p).locator("[data-access-signout]").click();
    const q = p.getByRole("alertdialog"); await expect(q).toBeVisible(); await expect(q).toContainText("may or may not have been applied");
    await q.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(q).toHaveCount(0);
    V(await p.evaluate(() => (window as any).__logouts)).toBe(0);
    V(await p.evaluate(() => (window as any).__d.sends.length)).toBe(1);
    await expect(view(p)).toBeVisible(); await expect(p.locator("[data-danger-warning]")).toBeVisible();
    await done(p);
  });
});
