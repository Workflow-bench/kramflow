// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import { brokenWords } from "../legibility";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 120_000 });
// PR #71 reconciled into the release candidate: the REAL Run page, live store, command client, session picker, popover, takeover
// dialog and confirm dialog. Every /api/live command is held until the test answers it. SYNTHETIC transport and capabilities.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'checking',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
STUBS["@/lib/display-engine/store"] = STUBS["@/lib/display-engine/store"].replace("state:{registry:{},groups:[],speakerReady:{}}", "state:{registry:{},groups:[],speakerReady:{},broadcasts:{active:[],scheduled:[],history:[]}}");
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-run-switch.tsx", path.join(__dirname, "session-switch-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11";
const now = () => new Date().toISOString();
const row = (patch: Record<string, unknown> = {}) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version: 20, controller_id: null, controller_claimed_at: null, ...patch });
const auth = (r: Record<string, any>) => ({ ok: true, serverNow: now(), controllerId: r.controller_id, claimedAt: r.controller_claimed_at, version: r.version, holder: r.controller_id === OTHER ? { name: "Sam Caller" } : null, request: null, capabilities: { receipts: false } });
const WORLDS: Record<string, Record<string, unknown>> = {
  "nothing-active": row({ active_session_id: null, progress_by_session: {} }),
  "mine-started": row({ controller_id: ME, controller_claimed_at: now() }),
  "mine-not-started": row({ controller_id: ME, controller_claimed_at: now(), progress_by_session: {} }),
  "other-holds": row({ controller_id: OTHER, controller_claimed_at: now() }),
  "lease-expired": row({ controller_id: OTHER, controller_claimed_at: new Date(Date.now() - 120_000).toISOString(), progress_by_session: {} }),
};
async function open(world: string, extra: Record<string, unknown> = {}, size = { width: 1280, height: 800 }): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  const errors: string[] = []; (p as any).__errors = errors; p.on("pageerror", (e) => errors.push(String(e)));
  const r = WORLDS[world];
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", row: r, authority: auth(r), ...extra }))}`);
  await p.locator("[data-shell-header]").waitFor();
  await trigger(p).waitFor();
  await p.waitForTimeout(300);
  return p;
}
const close = async (p: Page) => { expect((p as any).__errors).toEqual([]); await p.close(); };
const trigger = (p: Page) => p.locator("[data-session-picker-role=active]").first();
const option = (p: Page, id: string) => p.locator(`[data-session-option][data-session-id="${id}"]`);
const notice = (p: Page) => p.locator("[data-session-notice]");
const calls = (p: Page) => p.evaluate(() => (window as any).__h.calls().filter((c: any) => c.method === "PATCH").map((c: any) => c.body)) as Promise<any[]>;
const allCalls = (p: Page) => p.evaluate(() => (window as any).__h.calls().length) as Promise<number>;
const patchIndex = async (p: Page, n: number) => p.evaluate((k) => { const all = (window as any).__h.calls(); let seen = -1; for (let i = 0; i < all.length; i++) if (all[i].method === "PATCH" && ++seen === k) return i; return -1; }, n);
const reply = async (p: Page, n: number, status: number, body: unknown) => { const i = await patchIndex(p, n); expect(i).toBeGreaterThanOrEqual(0); await p.evaluate(([j, s, b]) => (window as any).__h.json(j, s, b), [i, status, body] as const); };
const drop = async (p: Page, n: number) => { const i = await patchIndex(p, n); await p.evaluate((j) => (window as any).__h.reject(j), i); };
const openPicker = async (p: Page) => { await trigger(p).click(); await expect(p.locator("[data-session-switcher]")).toBeVisible(); };
const okState = (patch: Record<string, unknown>) => ({ ok: true, state: row({ version: 21, ...patch }) });

describe("first session, lease and takeover", () => {
  it("nothing active, nobody in control: no 'already started' question; Take control and show… claims the lease, then switches once", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("nothing-active");
    await openPicker(p); await option(p, "session-b").click();
    await expect(notice(p)).toContainText("needs control of the show");
    await expect(p.getByText("already started")).toHaveCount(0);
    expect(await calls(p)).toEqual([]);
    await notice(p).getByRole("button", { name: /Take control and show Day 1 Evening/ }).click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    expect((await calls(p))[0]).toMatchObject({ action: "claimControl", force: false });
    expect((await calls(p))[0].reason).toBeUndefined();
    await reply(p, 0, 200, okState({ active_session_id: null, progress_by_session: {}, controller_id: ME, controller_claimed_at: now() }));
    await expect.poll(async () => (await calls(p)).length).toBe(2);
    expect((await calls(p))[1]).toMatchObject({ action: "selectSession", sessionId: "session-b" });
    await expect(p.locator("[data-session-switcher]")).toBeVisible(); // stays open until the server confirms
    await reply(p, 1, 200, okState({ active_session_id: "session-b", progress_by_session: {}, controller_id: ME, controller_claimed_at: now() }));
    await expect(p.locator("[data-session-switcher]")).toHaveCount(0);
    await expect(trigger(p)).toContainText("Evening"); await expect(trigger(p)).toBeFocused();
    expect(await calls(p)).toHaveLength(2);
    await close(p);
  });
  it("a refused claim sends no switch", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("nothing-active");
    await openPicker(p); await option(p, "session-c").click(); await notice(p).getByRole("button", { name: /Take control/ }).click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    await reply(p, 0, 423, { ok: false, error: "locked", controllerId: OTHER });
    await expect(notice(p)).toContainText("Couldn't take control");
    await p.waitForTimeout(300); expect(await calls(p)).toHaveLength(1);
    await close(p);
  });
  it("another operator holds control: Take over… asks for a reason, names both effects, claims with force and the reason, then switches", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("other-holds");
    await openPicker(p); await option(p, "session-c").click();
    await expect(notice(p)).toContainText("has control");
    expect(await calls(p)).toEqual([]);
    await notice(p).getByRole("button", { name: "Take over…" }).click();
    const d = p.getByRole("dialog", { name: "Take over control?" });
    await expect(d).toContainText("It also switches every connected display to Day 2 Morning.");
    expect(await d.evaluate((el) => !!el.closest("[data-shell-header]"))).toBe(false); // portalled out of the header
    await expect(p.locator("[data-session-switcher]")).toBeVisible(); // the picker did not close underneath
    await d.getByRole("button", { name: "Take Over" }).click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    const claim = (await calls(p))[0];
    expect(claim).toMatchObject({ action: "claimControl", force: true }); expect(claim.reason).toMatch(/stopped responding/);
    await reply(p, 0, 200, okState({ controller_id: ME, controller_claimed_at: now() }));
    await expect.poll(async () => (await calls(p)).length).toBe(2);
    expect((await calls(p))[1]).toMatchObject({ action: "selectSession", sessionId: "session-c" });
    await close(p);
  });
  it("an expired lease is treated as free: Take control, not Take over", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("lease-expired");
    await openPicker(p); await option(p, "session-b").click();
    await expect(notice(p).getByRole("button", { name: /Take control and show/ })).toBeVisible();
    await expect(notice(p).getByRole("button", { name: "Take over…" })).toHaveCount(0);
    await close(p);
  });
  it("with control and a started show, the switch is confirmed in a portalled dialog; without a started show it goes straight out", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-started");
    await openPicker(p); await option(p, "session-b").click();
    const d = p.getByRole("alertdialog");
    await expect(d).toContainText("already started");
    expect(await d.evaluate((el) => el.closest("[data-shell-header]") === null)).toBe(true);
    expect(await calls(p)).toEqual([]);
    await d.getByRole("button", { name: "Switch Session" }).click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    await close(p);
    const q = await open("mine-not-started");
    await openPicker(q); await option(q, "session-b").click();
    await expect.poll(async () => (await calls(q)).length).toBe(1);
    await expect(q.getByRole("alertdialog")).toHaveCount(0);
    await close(q);
  });
});

describe("answers: refusals, uncertainty, no resend, no stale status", () => {
  const CASES: [string, (p: Page) => Promise<void>, RegExp][] = [
    ["423", (p) => reply(p, 0, 423, { ok: false, error: "locked" }), /need control of the show/],
    ["401", (p) => reply(p, 0, 401, { ok: false, error: "Unauthorized" }), /access no longer allows/],
    ["403", (p) => reply(p, 0, 403, { ok: false, error: "nope" }), /access no longer allows/],
    ["404", (p) => reply(p, 0, 404, { ok: false, error: "Session not found" }), /no longer exists/],
    ["409 state_changed", (p) => reply(p, 0, 409, { ok: false, code: "state_changed", error: "x", state: row({ controller_id: ME, controller_claimed_at: now(), progress_by_session: {}, version: 22 }) }), /moved on/],
    ["500", (p) => reply(p, 0, 500, { ok: false }), /No confirmation from the server/],
    ["200 malformed", (p) => reply(p, 0, 200, { ok: true }), /No confirmation from the server/],
    ["network", (p) => drop(p, 0), /No confirmation from the server/],
  ];
  for (const [label, answer, text] of CASES) {
    it(`${label}: the current session stays selected, the reason is shown, nothing is sent again`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open("mine-not-started");
      await openPicker(p); await option(p, "session-c").click();
      await expect.poll(async () => (await calls(p)).length).toBe(1);
      await answer(p);
      await expect(notice(p)).toContainText(text);
      await expect(trigger(p)).toContainText("Morning"); await expect(trigger(p)).not.toContainText("Day 2");
      await expect(option(p, "session-a")).toHaveAttribute("aria-current", "true");
      await p.waitForTimeout(400); expect(await calls(p)).toHaveLength(1);
      await close(p);
    });
  }
  it("a network failure after an earlier 423 is reported as uncertain, not as the earlier refusal", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started");
    await openPicker(p); await option(p, "session-c").click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    await reply(p, 0, 423, { ok: false, error: "locked" });
    await expect(notice(p)).toContainText("need control");
    await option(p, "session-b").click();
    await expect.poll(async () => (await calls(p)).length).toBe(2);
    await drop(p, 1);
    await expect(notice(p)).toContainText("No confirmation from the server");
    await close(p);
  });
  it("an answer that arrives after the account changed is silent; the panel stays open while a switch is in flight", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started");
    await openPicker(p); await option(p, "session-c").click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    await p.mouse.click(5, 700); await expect(p.locator("[data-session-switcher]")).toBeVisible();
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await reply(p, 0, 423, { ok: false, error: "locked" });
    await p.waitForTimeout(500);
    await expect(notice(p)).toHaveCount(0);
    await close(p);
  });
});

describe("capabilities decide what is offered; the server still decides", () => {
  it("live.call only: every other session is unavailable and nothing is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started", { role: "editor", caps: ["live.call"] });
    await openPicker(p);
    await expect(option(p, "session-b")).toHaveAttribute("aria-disabled", "true");
    await expect(p.locator("[data-session-readonly]")).toBeVisible();
    await option(p, "session-b").click({ force: true }); // aria-disabled stays focusable and pressable; the press explains why
    await expect(notice(p)).toContainText("You can't change the live session");
    expect(await calls(p)).toEqual([]);
    await close(p);
  });
  it("show-scoped live.control: only shows where both ends are covered are offered", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started", { role: "editor", caps: ["live.call"], byShow: { "session-a": ["live.control"], "session-b": ["live.control"] } });
    await openPicker(p);
    await expect(option(p, "session-b")).not.toHaveAttribute("aria-disabled", "true");
    await expect(option(p, "session-c")).toHaveAttribute("aria-disabled", "true");
    await option(p, "session-b").click();
    await expect.poll(async () => (await calls(p)).length).toBe(1);
    await close(p);
  });
  it("control rights without live.call: no Take control offer when nobody holds the lease", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("nothing-active", { role: "editor", caps: ["live.control"] });
    await openPicker(p); await option(p, "session-b").click();
    await expect(notice(p)).toContainText("you can't take control here");
    await expect(notice(p).getByRole("button")).toHaveCount(0);
    expect(await calls(p)).toEqual([]);
    await close(p);
  });
});

describe("list, keyboard and layout", () => {
  it("archived shows are hidden, all others reachable; arrows, Home and End move focus; Escape closes and returns focus", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started");
    await openPicker(p);
    await expect(option(p, "session-e")).toHaveCount(0);
    await expect(p.locator("[data-session-option]")).toHaveCount(4);
    await expect(option(p, "session-a")).toBeFocused();
    await p.keyboard.press("ArrowDown"); await expect(option(p, "session-b")).toBeFocused();
    await p.keyboard.press("End"); await expect(option(p, "session-d")).toBeFocused();
    await p.keyboard.press("ArrowDown"); await expect(option(p, "session-a")).toBeFocused();
    await p.keyboard.press("Home"); await expect(option(p, "session-a")).toBeFocused();
    await p.keyboard.press("ArrowUp"); await expect(option(p, "session-d")).toBeFocused();
    await p.keyboard.press("Escape"); await expect(p.locator("[data-session-switcher]")).toHaveCount(0); await expect(trigger(p)).toBeFocused();
    expect(await calls(p)).toEqual([]);
    await close(p);
  });
  it("when the live session is not first, focus lands on it and stays there", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open("mine-not-started");
    await p.evaluate(() => (window as any).__h.push({ active_session_id: "session-c" }));
    await expect(trigger(p)).toContainText("Day 2");
    await openPicker(p);
    await expect(option(p, "session-c")).toBeFocused();
    await p.waitForTimeout(500);
    await expect(option(p, "session-c")).toBeFocused();
    await close(p);
  });
  for (const size of [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1280, height: 800 }]) for (const zoom of [100, 200]) {
    it(`${size.width}x${size.height} at ${zoom}% text: the panel stays inside the viewport, the long name wraps, the last show can be reached`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open("mine-not-started", {}, size);
      await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      await openPicker(p); await p.waitForTimeout(300);
      const last = option(p, "session-d"); await last.scrollIntoViewIfNeeded();
      const m = await p.locator("[data-session-switcher]").evaluate((el) => { const panel = el.closest("[role=dialog]")!.getBoundingClientRect(); const list = el.querySelector("ul")!; return { l: panel.left, r: panel.right, vw: document.documentElement.clientWidth, sideways: list.scrollWidth - list.clientWidth }; });
      const label = `${size.width}@${zoom}`;
      expect(m.l, label).toBeGreaterThanOrEqual(-1); expect(m.r, label).toBeLessThanOrEqual(m.vw + 1); expect(m.sideways, label).toBeLessThanOrEqual(1);
      await expect(last).toBeInViewport();
      expect([...new Set(await brokenWords(p))].filter((w) => w === "Day" || w === "Morning" || w === "Afternoon"), `${label}: day and session names stay whole`).toEqual([]);
      if (process.env.SWITCH_SHOTS && (size.width === 390 || size.width === 1280) && zoom === 100) await p.screenshot({ path: path.join(process.env.SWITCH_SHOTS, `fixture-switch-${size.width}.png`) });
      await close(p);
    });
  }
});
