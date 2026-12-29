// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__devices, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { ACCOUNT_SCHEMA, REVOKE_ONE_REASON, UNAVAILABLE_NOTES } from "@/lib/auth/account-sessions";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 90_000 });
// Settings 10: Signed-in devices through the REAL Settings page, section switcher, account hook, panel and shared Button/ConfirmDialog. Only the outside world (the session answer with every failure, and the auth provider's two sign-out
// actions) is scripted in qa/nav/account-fixture.ts. CONTROLLED-transport proof of page behaviour: NOT the real routes, GoTrue or Postgres (route tests and the isolated-stack script cover those). No password-reset, logout or provider
// request is ever made by the page itself; a recorder asserts it. This file also holds the NEW-SHAPE POSITIVE TWINS of the seven original Codex browser probes (codex-audit/probes.test.ts): those script the OLD answer shape, which the
// strict contract now refuses before their original assertion, so each twin below keeps that probe's intent against the current shape (mapping in the handoff).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:window.__auth.identity(),lock:()=>window.__auth.lock(),signOutEverywhere:(a,b,c)=>window.__auth.everywhere(a,b,c)});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "account-fixture.ts")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const X = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__devices[f](...args), [fn, a] as [string, any[]]);
const U = { a: "user-aaaa", b: "user-bbbb" };
const SID = (i: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;
const T0 = Date.UTC(2026, 10, 25, 10);
const ent = (i: number, over: Record<string, unknown> = {}) => ({ sessionId: SID(i), browser: "Chrome", system: "macOS", startedAtMs: T0, refreshedAtMs: T0 + 3_600_000, expiresAtMs: null, current: i === 1, ...over });
function body(uid = U.a, entries: any[] = [ent(1), ent(2, { browser: "Safari", system: "iOS" })], over: Record<string, unknown> = {}): any {
  return { ok: true, schema: ACCOUNT_SCHEMA, version: 1, accountId: uid, capturedAt: "2026-11-25T12:00:00.000Z", directory: { available: true, complete: true, total: entries.length, currentVerified: true, entries }, capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: false, reason: REVOKE_ONE_REASON } }, ...over };
}
const unavailable = (uid = U.a, reason: "not_installed" | "provider_unsupported" = "not_installed") => body(uid, [], { directory: { available: false, reason, note: UNAVAILABLE_NOTES[reason] } });
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, opts: { settle?: boolean; ctx?: Record<string, unknown>; section?: string } = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, ...(opts.ctx ?? {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10_000);
  p.on("pageerror", (e) => console.warn("[account pageerror]", String(e).slice(0, 300)));
  await p.addInitScript(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, ms === 15000 ? 300 : ms, ...a); }); // harness only: the 15 s read deadline becomes 0.3 s
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: U.a, body: body(), ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, opts.section ?? "Signed-in devices");
  if (opts.settle !== false) await p.locator("[data-account]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const close = async (p: Page) => { await p.context().close(); };
const root = (p: Page) => p.locator("[data-account]").first();
const paints = (p: Page, n = 3) => p.evaluate((k) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const noWrites = async (p: Page) => { expect(await X(p, "forbidden")).toEqual([]); expect(await X(p, "beacons")).toEqual([]); expect((await X(p, "calls")).filter((c: any) => c.method !== "GET")).toEqual([]); };
const reads = (p: Page) => X(p, "count") as Promise<number>;
const everywhereBtn = (p: Page) => p.locator("[data-signout-everywhere]");
const dialog = (p: Page) => p.getByRole("alertdialog");
const confirmBtn = (p: Page) => dialog(p).getByRole("button", { name: /Sign out everywhere|Signing out|Send new request/ });
const announce = (p: Page) => p.locator("[data-account-announce]");
const sent = (p: Page) => X(p, "everywhere") as Promise<{ accountId: string; attemptId: string }[]>;

describe("D01 strict bounded reads (twins of the original probes + new)", () => {
  it("twin of 'partial ok:true causes a page error': a body that is only {ok:true} is a recoverable error, not a page crash", async (ctx) => {
    SKIP(ctx);
    const p = await open({ dflt: { mode: "hold" } }, undefined, { settle: false });
    const errors: string[] = []; p.on("pageerror", (e) => errors.push(e.message));
    await p.waitForFunction(() => (window as any).__devices.held() > 0);
    await X(p, "releaseAll", { mode: "ok", body: { ok: true } });
    await expect(p.locator("[data-account-error='invalid']")).toBeVisible();
    await expect(p.locator("[data-account-try-again]")).toBeVisible();
    expect(errors).toEqual([]);
    await close(p);
  });
  it("twin of 'available true with no entries becomes an empty list': a missing or empty list is unreadable, never 'no sessions'", async (ctx) => {
    SKIP(ctx);
    for (const dir of [{ available: true, complete: true, total: 1, currentVerified: true }, { available: true, complete: true, total: 0, currentVerified: true, entries: [] }]) {
      const p = await open({ body: body(U.a, [], { directory: dir }) });
      await expect(p.locator("[data-account-error='invalid']")).toBeVisible();
      await expect(p.locator("[data-sessions], [data-session-row]")).toHaveCount(0);
      await close(p);
    }
  });
  it("twin of 'null last seen is rendered as the epoch': an unknown (null, which is what a NaN becomes on the wire) time is shown as not recorded; an impossible one makes the answer unreadable", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: body(U.a, [ent(1, { refreshedAtMs: null }), ent(2)]) });
    await expect(p.locator("[data-session-row='current']")).toContainText("Last refreshed not refreshed yet");
    await expect(root(p)).not.toContainText(/1969|1970/);
    await close(p);
    for (const t of [0, -5, "yesterday"]) { const q = await open({ body: body(U.a, [ent(1, { refreshedAtMs: t })]) }); await expect(q.locator("[data-account-error='invalid']")).toBeVisible(); await close(q); }
  });
  it("twin of 'abort-ignoring read stays Loading': a reply that never arrives, and a body that never ends, both end as an error with Try again", async (ctx) => {
    SKIP(ctx);
    for (const mode of ["hang", "slowbody"]) {
      const p = await open({ dflt: { mode } }, undefined, { settle: false });
      await expect(p.locator("[data-account-error='unavailable']")).toBeVisible({ timeout: 8_000 });
      await expect(root(p)).not.toContainText("Loading");
      await expect(p.locator("[data-account-try-again]")).toBeVisible();
      await close(p);
    }
  });
  it("twin of 'first read failure offers no recovery': a 503 gives a read-only Try again that sends nothing and recovers; repeated clicks make one read", async (ctx) => {
    SKIP(ctx);
    const p = await open({ dflt: { mode: "status", status: 503, body: { ok: false } } });
    await expect(p.getByRole("alert").first()).toContainText("couldn't be read");
    await X(p, "setDefault", { mode: "hold" });
    const before = await reads(p);
    await p.locator("[data-account-try-again]").dblclick();
    await p.waitForFunction(() => (window as any).__devices.held() > 0);
    expect(await reads(p)).toBe(before + 1); // one read at a time
    await X(p, "releaseAll", { mode: "ok", body: body() });
    await expect(p.locator("[data-session-row]")).toHaveCount(2);
    await noWrites(p);
    await close(p);
  });
  it("shows every distinct state in its own words: a real list, 'not installed', 'not supported', each with its reason, never as an empty list", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-session-row='current']")).toContainText("Chrome on macOS");
    await expect(p.locator("[data-session-row='current']")).toContainText("This browser session");
    await expect(p.locator("[data-session-row='other']")).toContainText("Safari on iOS");
    await expect(p.locator("[data-account-hint]")).toContainText("isn't a physical device");
    await expect(p.locator("[data-account-hint]")).toContainText("can be wrong");
    await expect(root(p)).not.toContainText(/last (seen|activity)|location|registered device/i);
    await close(p);
    for (const reason of ["not_installed", "provider_unsupported"] as const) {
      const q = await open({ body: unavailable(U.a, reason) });
      await expect(q.locator(`[data-sessions-unavailable='${reason}']`)).toContainText(UNAVAILABLE_NOTES[reason].slice(0, 40));
      await expect(q.locator("[data-sessions], [data-session-row]")).toHaveCount(0);
      await expect(q.locator("[data-signout-here]")).toBeVisible(); await expect(everywhereBtn(q)).toBeVisible(); // the supported actions stay
      await close(q);
    }
  });
  it("per-session revoke is honestly unavailable with its exact reason, and no per-session control exists; a contradictory 'revoke available' answer is refused", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-revoke-one-unavailable]")).toContainText("Ending one session isn't available");
    await expect(p.locator("[data-revoke-one-unavailable]")).toContainText("no supported way to end one named session");
    await expect(p.getByRole("button", { name: /revoke|remove|end session|sign out this session/i })).toHaveCount(0);
    await close(p);
    const q = await open({ body: body(U.a, undefined, { capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: true } } }) });
    await expect(q.locator("[data-account-error='unexpected']")).toBeVisible();
    await expect(q.locator("[data-session-row]")).toHaveCount(0);
    await close(q);
  });
  it("a 401 or 403 on refresh clears the private rows, the open confirmation and notices at once; a 503 keeps the SAME account's list, visibly stale, until recovery", async (ctx) => {
    SKIP(ctx);
    for (const status of [401, 403]) {
      const p = await open();
      await everywhereBtn(p).click(); await expect(dialog(p)).toBeVisible();
      await X(p, "setDefault", { mode: "status", status, body: { ok: false } });
      await p.locator("[data-account-refresh]").click({ force: true }).catch(() => {});
      await p.keyboard.press("Escape");
      await p.locator("[data-account-refresh]").click();
      await expect(p.locator("[data-account-error='denied']")).toBeVisible();
      await expect(root(p)).not.toContainText("Chrome on macOS");
      await expect(p.locator("[data-session-row], [data-account-actions], [data-account-stale]")).toHaveCount(0);
      await expect(dialog(p)).toHaveCount(0);
      await close(p);
    }
    const p = await open();
    await X(p, "setDefault", { mode: "status", status: 503, body: { ok: false } });
    await p.locator("[data-account-refresh]").click();
    await expect(p.locator("[data-account-stale]")).toContainText("Showing the list read at");
    await expect(p.locator("[data-session-row]")).toHaveCount(2);
    await X(p, "setDefault", { mode: "ok", body: body() });
    await p.locator("[data-account-stale]").getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-account-stale]")).toHaveCount(0);
    await close(p);
  });
});

describe("D02 account ownership and privacy", () => {
  it("twin of 'a different account keeps the first account's device': A -> B -> A starts clean each time, with a new read, and a late old reply stays silent", async (ctx) => {
    SKIP(ctx);
    const A = () => body(U.a, [ent(1, { browser: "Firefox", system: "Linux" })]), B = () => body(U.b, [ent(1, { browser: "Edge", system: "Windows" })]);
    const p = await open({ body: A() });
    await expect(p.locator("[data-session-row]")).toContainText("Firefox on Linux");
    const n0 = await reads(p);
    await X(p, "setDefault", { mode: "hold" });
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await p.waitForFunction(() => (window as any).__devices.held() > 0);
    await expect(root(p)).not.toContainText("Firefox"); // no stale frame of A while B's read is pending
    expect(await reads(p)).toBe(n0 + 1);
    await X(p, "release", 0, { mode: "ok", body: B() });
    await expect(p.locator("[data-session-row]")).toContainText("Edge on Windows");
    await expect(p.locator("[data-account-email]")).toHaveText("user-bbbb@example.com");
    await X(p, "setDefault", { mode: "hold" });
    await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await p.waitForFunction(() => (window as any).__devices.held() > 0);
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await p.evaluate(() => (window as any).__setUser("user-aaaa")); // A -> B -> A: a different owner each time
    await expect(root(p)).not.toContainText("Edge on Windows");
    await X(p, "releaseAll", { mode: "ok", body: A() }); // late replies, including the ones for older owners
    await paints(p, 4);
    await expect(p.locator("[data-session-row]")).toContainText("Firefox on Linux");
    await expect(root(p)).not.toContainText("Edge");
    await close(p);
  });
  it("an answer for another account is refused, even when it is well formed", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: body(U.b, [ent(1, { browser: "Edge", system: "Windows" })]) });
    await expect(p.locator("[data-account-error='invalid']")).toBeVisible();
    await expect(root(p)).not.toContainText("Edge");
    await close(p);
  });
  it("signing out of the identity clears rows, the open confirmation and any notice, and starts no read", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await everywhereBtn(p).click(); await expect(dialog(p)).toBeVisible();
    const n = await reads(p);
    await p.evaluate(() => (window as any).__setUser(null));
    await expect(root(p)).toContainText("Loading"); // nothing of the old account; an unknown identity reads nothing
    await expect(root(p)).not.toContainText("Chrome");
    expect(await reads(p)).toBe(n);
    await close(p);
  });
  it("keeps its state across section browsing for the same account without a new read, and says plainly that it is about the account, not this event's people", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-account-scope]")).toContainText("across every event");
    await expect(p.locator("[data-account-scope]")).toContainText("event owners can't see or end your sessions");
    await expect(p.locator("[data-account-identity]")).toContainText("user-aaaa@example.com");
    const n = await reads(p);
    await everywhereBtn(p).click(); await expect(dialog(p)).toBeVisible();
    await p.keyboard.press("Escape");
    await goTo(p, "Event Details"); await goTo(p, "Signed-in devices");
    await expect(p.locator("[data-session-row]")).toHaveCount(2);
    expect(await reads(p)).toBe(n);
    await close(p);
  });
});

describe("D03/D04 explicit sign-out scopes and an honest workflow", () => {
  it("'Sign out of this browser' says what it ends, runs once on a double click, and a refusal is worded as not confirmed", async (ctx) => {
    SKIP(ctx);
    const p = await open({ lock: "hold" });
    await expect(p.locator("[data-account-actions]")).toContainText("Other tabs and windows in this browser share it");
    await expect(p.locator("[data-account-actions]")).toContainText("Your other sessions on other browsers or devices stay signed in");
    await p.locator("[data-signout-here]").dblclick();
    await expect.poll(() => X(p, "locks")).toBe(1); // the question now reads what other tabs are sending before it answers, so the request starts a moment after the click, not within it
    await p.waitForTimeout(400); expect(await X(p, "locks"), "a double click still sends once").toBe(1);
    await X(p, "lockRelease", false);
    await expect(p.locator("[data-signout-here-failed]")).toContainText("may or may not still be signed in");
    await close(p);
  });
  it("'Sign out everywhere' names the account, the scope and the effects; Cancel, Escape and a backdrop click send nothing; focus returns to the button", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await everywhereBtn(p).focus(); await p.keyboard.press("Enter");
    await expect(dialog(p)).toBeVisible();
    await expect(dialog(p)).toContainText("This ends every session of Ada Operator.");
    await expect(p.locator("[data-everywhere-account]")).toHaveText("user-aaaa@example.com");
    for (const need of ["Only this account", "every other browser and device", "every event", "until that pass expires", "Unsaved changes are not saved", "returns to the start page", "Closing this box before you confirm sends nothing"]) await expect(dialog(p)).toContainText(need);
    await dialog(p).getByRole("button", { name: "Cancel" }).click(); await expect(dialog(p)).toHaveCount(0);
    await everywhereBtn(p).click(); await p.keyboard.press("Escape"); await expect(dialog(p)).toHaveCount(0);
    await expect(everywhereBtn(p)).toBeFocused();
    await everywhereBtn(p).click(); await p.mouse.click(5, 5); await expect(dialog(p)).toHaveCount(0);
    expect(await sent(p)).toEqual([]);
    await noWrites(p);
    await close(p);
  });
  it("confirming sends ONE frozen attempt for this account only, and a double click does not send twice", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "hold" });
    await everywhereBtn(p).click();
    await confirmBtn(p).dblclick();
    await expect(announce(p)).toContainText("Signing out everywhere");
    const s = await sent(p);
    expect(s).toHaveLength(1);
    expect(s[0].accountId).toBe("user-aaaa");
    expect(s[0].attemptId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await p.keyboard.press("Escape"); // an in-flight request cannot be closed or cancelled from here
    await expect(dialog(p)).toBeVisible();
    await expect(dialog(p)).not.toContainText(/cancel(led)? the request/i);
    await X(p, "evRelease", { kind: "done" });
    await close(p);
  });
  it("a lost reply is UNKNOWN, not 'nothing changed' and not 'still signed in everywhere'; it offers a read-only check and, only deliberately, a NEW request; nothing is ever sent automatically", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    const u = p.locator("[data-everywhere-unknown]");
    await expect(u).toContainText("isn't known");
    await expect(u).toContainText("may or may not have been carried out");
    await expect(u).not.toContainText(/nothing (was )?changed|still signed in everywhere|you are signed out everywhere|is safe|safe to/i);
    await expect(announce(p)).toContainText("not known");
    expect(await sent(p)).toHaveLength(1);
    await paints(p, 5); expect(await sent(p)).toHaveLength(1);
    const n = await reads(p);
    await p.locator("[data-everywhere-check]").click();
    await expect(u).toContainText("This browser session still works. That alone doesn't show whether your other sessions ended or stayed.");
    expect(await reads(p)).toBe(n + 1);
    await expect(u).toBeVisible(); // a read-only check leaves the unresolved attempt in place
    await noWrites(p);
    await close(p);
  });
  it("R1 M2: unknown -> open a new confirmation -> Cancel / Escape / backdrop: the original unknown stays, nothing is sent, and the new confirmation is framed as a NEW request needing acknowledgement", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    const u = p.locator("[data-everywhere-unknown]"); await expect(u).toBeVisible();
    const first = (await sent(p))[0].attemptId;
    await u.getByRole("button", { name: /Send a new request/ }).click();
    await expect(dialog(p)).toContainText("Send a new request?");
    await expect(p.locator("[data-everywhere-again]")).toContainText("doesn't repeat or settle the earlier one");
    await expect(p.locator("[data-everywhere-again]")).toContainText("including any sign-in made since the earlier request");
    await expect(dialog(p)).not.toContainText(/is safe|safe to|nothing more/i);
    await expect(confirmBtn(p)).toBeDisabled(); // not without the acknowledgement
    await dialog(p).getByRole("button", { name: "Cancel" }).click(); await expect(dialog(p)).toHaveCount(0);
    await expect(u).toBeVisible();
    await u.getByRole("button", { name: /Send a new request/ }).click(); await p.keyboard.press("Escape"); await expect(dialog(p)).toHaveCount(0); await expect(u).toBeVisible();
    await u.getByRole("button", { name: /Send a new request/ }).click(); await p.mouse.click(5, 5); await expect(dialog(p)).toHaveCount(0); await expect(u).toBeVisible();
    expect(await sent(p)).toHaveLength(1); expect((await sent(p))[0].attemptId).toBe(first);
    await expect(u).toContainText("isn't known"); await expect(p.locator("[data-everywhere-refused]")).toHaveCount(0);
    await close(p);
  });
  it("R1 M2: unknown -> NEW request refused (409/401) keeps the original unknown and says the refusal is about the new request only; unknown -> NEW unknown gives two separate unresolved notices", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    const u = p.locator("[data-everywhere-unknown]"); await expect(u).toHaveCount(1);
    await X(p, "evMode", "refused");
    await u.getByRole("button", { name: /Send a new request/ }).click(); await p.locator("[data-everywhere-ack]").check(); await expect(confirmBtn(p)).toBeEnabled(); await confirmBtn(p).click();
    const r = p.locator("[data-everywhere-refused]");
    await expect(r).toContainText("latest sign-out-everywhere request wasn't carried out");
    await expect(r).toContainText("says nothing about any earlier request");
    await expect(r).not.toContainText(/nothing was changed|nothing changed/i);
    await expect(u).toHaveCount(1); await expect(u).toContainText("isn't known"); // the original survives
    const s2 = await sent(p); expect(s2).toHaveLength(2); expect(s2[1].attemptId).not.toBe(s2[0].attemptId);
    await r.getByRole("button", { name: /Hide this message/ }).click(); await expect(r).toHaveCount(0); await expect(u).toHaveCount(1);
    await X(p, "evMode", "unknown");
    await u.getByRole("button", { name: /Send a new request/ }).click(); await p.locator("[data-everywhere-ack]").check(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-unknown]")).toHaveCount(2);
    expect(await sent(p)).toHaveLength(3);
    const ids = await p.locator("[data-everywhere-unknown]").evaluateAll((els) => els.map((e) => e.getAttribute("data-attempt")));
    expect(new Set(ids).size).toBe(2);
    await close(p);
  });
  it("R1 M2: 'Stop showing this' hides ONE notice, says it only stops presentation, and does not touch the other; a 401 on the read-back keeps the unknown with the signed-out wording", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    const u = p.locator("[data-everywhere-unknown]");
    await expect(u).toContainText("only hides this notice. It can't settle, undo or cancel the request");
    await X(p, "setDefault", { mode: "status", status: 401, body: { ok: false } });
    await p.locator("[data-everywhere-check]").click();
    await expect(p.locator("[data-account-error='denied']")).toBeVisible();
    await expect(p.locator("[data-everywhere-unknown]")).toContainText("This browser is no longer signed in, which fits it having been carried out; this page can't confirm that your other sessions ended.");
    await expect(root(p)).not.toContainText("Chrome on macOS");
    await p.locator("[data-everywhere-stop]").click();
    await expect(p.locator("[data-everywhere-unknown]")).toHaveCount(0);
    await close(p);
  });
  it("R1 M2: a LATE answer belongs only to its own attempt: a late refusal of the first marks only the first; the second stays unresolved", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    const u = p.locator("[data-everywhere-unknown]");
    await u.getByRole("button", { name: /Send a new request/ }).click(); await p.locator("[data-everywhere-ack]").check(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-unknown]")).toHaveCount(2);
    await X(p, "evLate", 0, { kind: "refused", status: 409 }); // the FIRST request's own late answer
    const items = p.locator("[data-everywhere-unknown]");
    await expect(items.nth(0)).toContainText("A late answer to this request has since said it wasn't carried out");
    await expect(items.nth(1)).not.toContainText("late answer");
    await expect(items.nth(1)).toContainText("isn't known");
    await close(p);
  });
  it("R1 M2: a late answer of the first request while a second is IN FLIGHT does not settle or cancel the second", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-unknown]")).toBeVisible();
    await X(p, "evMode", "hold");
    await p.locator("[data-everywhere-unknown]").getByRole("button", { name: /Send a new request/ }).click(); await p.locator("[data-everywhere-ack]").check(); await confirmBtn(p).click();
    await expect(announce(p)).toContainText("Signing out everywhere");
    await X(p, "evLate", 0, { kind: "refused", status: 409 });
    await expect(dialog(p)).toBeVisible(); await expect(confirmBtn(p)).toBeDisabled(); // still in flight
    expect(await X(p, "evHeld")).toBe(1);
    await X(p, "evRelease", { kind: "unknown" });
    await expect(p.locator("[data-everywhere-unknown]")).toHaveCount(2);
    await close(p);
  });
  it("a refusal of a FIRST request says nothing was ended for that request and offers Hide; the account stays as it was", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "refused" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-refused]")).toContainText("wasn't carried out");
    await expect(p.locator("[data-everywhere-refused]")).toContainText("ended nothing");
    await expect(p.locator("[data-session-row]")).toHaveCount(2);
    await p.locator("[data-everywhere-refused]").getByRole("button", { name: "Hide this message" }).click();
    await expect(p.locator("[data-everywhere-refused]")).toHaveCount(0);
    await close(p);
  });
  it("a sign-out answer that arrives after the account changed never settles the newer account's view", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "hold" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect.poll(() => sent(p)).toHaveLength(1); // the request starts after the question has read what other tabs are sending
    await X(p, "setDefault", { mode: "ok", body: body(U.b, [ent(1, { browser: "Edge", system: "Windows" })]) });
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.locator("[data-session-row]")).toContainText("Edge on Windows");
    await X(p, "evRelease", { kind: "unknown" });
    await paints(p, 5);
    await expect(p.locator("[data-everywhere-unknown], [data-everywhere-refused]")).toHaveCount(0);
    await expect(dialog(p)).toHaveCount(0);
    await expect(everywhereBtn(p)).toBeEnabled();
    await close(p);
  });
  it("gives safe, honest guidance: no event-removal advice for a lost device, no promise of recovery or instant cutoff, and a link (not a send) to the existing password reset page", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    const g = p.locator("[data-account-guidance]");
    await expect(g).toContainText("If a device is lost or shared");
    await expect(g).toContainText("Removing someone from an event is a different matter");
    await expect(g.getByRole("link", { name: "password reset page" })).toHaveAttribute("href", "/reset");
    await expect(root(p)).not.toContainText(/stops saving|instantly|recover (your )?(drafts|changes)|automatically saved|remove the person from the event under Collaborators/i);
    await p.locator("[data-account-limits] summary").click();
    await expect(p.locator("[data-account-limits]")).toContainText("doesn't save, recover or cancel anything");
    await noWrites(p);
    await close(p);
  });
  it("names unsaved Settings work before either sign-out, never offers to keep or recover it, and the notice leaves with the work", async (ctx) => {
    SKIP(ctx);
    const p = await open({}, undefined, { section: "Event Details", settle: false });
    const name = p.getByRole("textbox", { name: /Event name/i }).first();
    await expect(name).toBeEnabled(); await name.fill("ZZ dirty unsaved name");
    await goTo(p, "Signed-in devices"); await p.locator("[data-account]:not([data-load='loading'])").first().waitFor();
    await expect(p.locator("[data-account-unsaved]")).toContainText("lost when this browser signs out");
    await everywhereBtn(p).click();
    await expect(p.locator("[data-everywhere-unsaved]")).toContainText("Signing out does not save them");
    await expect(dialog(p)).not.toContainText(/recover|restore|keep your/i);
    await p.keyboard.press("Escape");
    expect(await sent(p)).toEqual([]);
    await close(p);
  });
  it("R1 M4: with unsaved Settings work the question comes BEFORE any sign-out call, from the real work-risk registry: Keep editing / Escape / backdrop call nothing and keep the exact text; Discard local work and sign out calls once", async (ctx) => {
    SKIP(ctx);
    const p = await open({ lock: "hold" }, undefined, { section: "Event Details", settle: false });
    const name = p.getByRole("textbox", { name: /Event name/i }).first();
    await expect(name).toBeEnabled(); await name.fill("Unsaved owner draft");
    await goTo(p, "Signed-in devices"); await p.locator("[data-account]:not([data-load='loading'])").first().waitFor();
    const q = () => p.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
    await p.locator("[data-signout-here]").click();
    await expect(q()).toContainText("unsaved changes"); await expect(q()).toContainText("not saved or kept anywhere");
    expect(await X(p, "locks")).toBe(0);
    await q().getByRole("button", { name: "Keep editing" }).click(); await expect(q()).toHaveCount(0); expect(await X(p, "locks")).toBe(0);
    await p.locator("[data-signout-here]").click(); await expect(q()).toBeVisible(); await p.keyboard.press("Escape"); await expect(q()).toHaveCount(0); // the question appears after a short read of what other tabs are sending: wait for it, then press Escape
    await p.locator("[data-signout-here]").click(); await expect(q()).toBeVisible(); await p.mouse.click(4, 4); await expect(q()).toHaveCount(0);
    expect(await X(p, "locks")).toBe(0);
    await goTo(p, "Event Details"); expect(await name.inputValue()).toBe("Unsaved owner draft"); await goTo(p, "Signed-in devices");
    // global path: the panel's own confirmation first, then the question, then (only on proceed) the single request
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect(q()).toBeVisible(); expect(await sent(p)).toEqual([]);
    await q().getByRole("button", { name: "Keep editing" }).click(); await expect(dialog(p)).toHaveCount(0); expect(await sent(p)).toEqual([]);
    await p.locator("[data-signout-here]").click(); // proceed on the local path
    await q().getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(() => X(p, "locks")).toBe(1);
    await X(p, "lockRelease", false); await expect(p.locator("[data-signout-here-failed]")).toBeVisible();
    await everywhereBtn(p).click(); await confirmBtn(p).click(); await expect(q()).toBeVisible();
    await q().getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await sent(p)).length).toBe(1);
    await close(p);
  });
  it("is keyboard-operable with a polite persistent status region, and leaves the Chat updates panel out of this section", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(announce(p)).toHaveAttribute("role", "status"); await expect(announce(p)).toHaveAttribute("aria-live", "polite");
    await p.locator("[data-account-refresh]").focus(); await p.keyboard.press("Enter");
    await expect(p.locator("[data-account-refresh]")).toBeFocused();
    await p.locator("[data-account-limits] summary").focus(); await p.keyboard.press("Enter");
    await expect(p.locator("[data-account-limits]")).toHaveAttribute("open", "");
    await expect(p.locator("[data-updates]")).toHaveCount(0);
    await close(p);
  });
});

describe("D06 geometry: 320x700, 390x844, 1024x600, 1200x750 at normal and 200% text", () => {
  const SIZES = [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1200, height: 750 }];
  for (const size of SIZES) for (const zoom of [100, 200]) {
    it(`${size.width}x${size.height} at ${zoom}% text: nothing clipped, nothing overlapping, touch targets at least 44px on a coarse pointer, the dialog fits`, async (ctx) => {
      SKIP(ctx);
      const coarse = size.width < 1000;
      const long = "Z".repeat(90);
      const p = await open({ name: long, body: body(U.a, [ent(1), ent(2, { browser: "Safari", system: "iOS", refreshedAtMs: null }), ent(3, { browser: "Other browser", system: "Unknown system" })]), everywhere: "unknown" }, size, { ctx: coarse ? { isMobile: true, hasTouch: true } : {} });
      await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      await p.locator("[data-account-limits] summary").click();
      await everywhereBtn(p).click(); await confirmBtn(p).click(); // ends as the unknown-outcome notice
      await expect(p.locator("[data-everywhere-unknown]")).toBeVisible();
      await expect(dialog(p)).toHaveCount(0); // the exit animation has ended
      await paints(p);
      const m = await p.evaluate(() => {
        const roots = [document.querySelector("[data-account]")!]; const vw = document.documentElement.clientWidth;
        const out: { clipped: string[]; small: string[]; overlaps: string[]; pageOverflow: number; coarse: boolean } = { clipped: [], small: [], overlaps: [], pageOverflow: document.documentElement.scrollWidth - vw, coarse: matchMedia("(pointer: coarse)").matches };
        for (const root of roots) for (const el of root.querySelectorAll<HTMLElement>("*")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 0.5 || r.left < -0.5)) out.clipped.push(`${el.tagName}.${String(el.className).slice(0, 40)}`); }
        const hit = [...roots[0].querySelectorAll<HTMLElement>("button, a[href], summary")].filter((e) => e.getBoundingClientRect().width > 0);
        hit.forEach((e) => { const r = e.getBoundingClientRect(); if (matchMedia("(pointer: coarse)").matches && r.height < 43.5) out.small.push(`${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)} h=${r.height.toFixed(1)}`); });
        for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) { if (hit[i].contains(hit[j]) || hit[j].contains(hit[i])) continue; const a = hit[i].getBoundingClientRect(), b = hit[j].getBoundingClientRect(); const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (w > 1 && h > 1) out.overlaps.push(`${(hit[i].textContent ?? "").slice(0, 20)} x ${(hit[j].textContent ?? "").slice(0, 20)}`); }
        return out;
      });
      expect(m.clipped, `clipped ${size.width}@${zoom}`).toEqual([]); expect(m.overlaps, "overlaps").toEqual([]);
      if (coarse) { expect(m.coarse).toBe(true); expect(m.small, "targets under 44px").toEqual([]); }
      expect(m.pageOverflow, "page overflow").toBeLessThanOrEqual(0);
      if (process.env.SHOTS_DIR) await p.screenshot({ path: `${process.env.SHOTS_DIR}/fixture-account-${size.width}x${size.height}-${zoom}pct-unknown-outcome.png`, fullPage: true });
      // the confirmation dialog: its buttons stay inside the window and reachable at this size/zoom
      await p.locator("[data-everywhere-unknown]").getByRole("button", { name: /Send a new request/ }).click();
      const d = await p.evaluate(() => { const el = document.querySelector("[role=alertdialog]") as HTMLElement | null; if (!el) return null; const r = el.getBoundingClientRect(); const body = el.querySelector("[data-confirm-body]") as HTMLElement | null; const bs = [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect()); return { fitsW: r.left >= -0.5 && r.right <= innerWidth + 0.5, fitsH: r.top >= -0.5 && r.bottom <= innerHeight + 0.5, buttonsInside: bs.every((b) => b.bottom <= innerHeight + 0.5 && b.top >= -0.5), bodyScrolls: !!body && body.scrollHeight > body.clientHeight + 1, bodyOverflowY: body ? getComputedStyle(body).overflowY : "" }; });
      expect(await splitOf(p, ["present", "request", "sessions", "understand"]), "words kept whole").toEqual([]);
      if (!d?.buttonsInside) console.warn("DIALOG-METRICS", size.width, zoom, JSON.stringify(await p.evaluate(() => { const el = document.querySelector("[role=alertdialog]") as HTMLElement; const r = el.getBoundingClientRect(); return { vh: innerHeight, top: r.top, bottom: r.bottom, h: r.height, btns: [...el.querySelectorAll("button")].map((b) => [Math.round(b.getBoundingClientRect().top), Math.round(b.getBoundingClientRect().bottom)]), bodyH: (el.querySelector("[data-confirm-body]") as HTMLElement).clientHeight }; }))); 
      expect(d?.fitsW).toBe(true); expect(d?.fitsH, "dialog inside the window").toBe(true); expect(d?.buttonsInside, "both buttons reachable inside the window").toBe(true);
      expect(d?.bodyScrolls ? ["auto", "scroll"].includes(d.bodyOverflowY) : true, "an overflowing dialog body must scroll").toBe(true);
      await close(p);
    });
  }
});

// Current-contract counterparts of the three Codex retest probes that the changed protocol makes incompatible (codex-retest/outcome.test.ts, two probes; codex-retest/route-residuals.test.ts, the capped-directory probe). The originals are preserved
// and unchanged. Each counterpart keeps the ORIGINAL behavioural assertion and changes only what the contract changed. A shape mismatch in an original is neither a regression nor proof of closure; these are the proof.
//   field/label                         original                                   current contract (why)
//   directory answer                    complete:true, no total                    complete + total (M3: "complete" must be provable from the account's total; a missing total is refused, not defaulted)
//   resend button                       "Send it again…"                           "Send a new request…" (M2: a later send is NEW intent, not a replay)
//   resend dialog                       confirm enabled at once, "Sign out everywhere"   confirm disabled until the acknowledgement box is ticked; button reads "Send new request"
//   unknown notice / refused notice     data-everywhere-unknown / -refused          same hooks (unchanged); the refused text now says it concerns the NEW request only
describe("Codex retest counterparts (original behaviour, current contract)", () => {
  it("counterpart of 'opening and cancelling resend must retain the first unknown outcome'", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-unknown]")).toBeVisible();
    await p.getByRole("button", { name: "Send a new request…" }).click(); // label changed (M2)
    await dialog(p).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(p.locator("[data-everywhere-unknown]")).toBeVisible(); // the ORIGINAL assertion
    await close(p);
  });
  it("counterpart of 'a refused resend must retain uncertainty about the first request'", async (ctx) => {
    SKIP(ctx);
    const p = await open({ everywhere: "unknown" });
    await everywhereBtn(p).click(); await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-unknown]")).toBeVisible();
    await X(p, "evMode", "refused");
    await p.getByRole("button", { name: "Send a new request…" }).click();
    await p.locator("[data-everywhere-ack]").check(); // new acknowledgement (M2)
    await confirmBtn(p).click();
    await expect(p.locator("[data-everywhere-refused]")).toBeVisible();
    await expect(root(p)).not.toContainText("nothing was changed"); // the ORIGINAL assertions
    await expect(p.locator("[data-everywhere-unknown]")).toBeVisible();
    await close(p);
  });
});
