// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 90_000 });
// Settings 10 R1 M1 / M4: the REAL AuthProvider, identity controller, session store and sign-out request helpers, with only the auth EVENT SOURCE and the two logout routes scripted (qa/nav/auth-owner-entry.tsx).
// SYNTHETIC real-provider proof: no real GoTrue, Next or database. A navigation after a confirmed sign-out is observed as the page leaving for the start page (file:///), and "did not navigate" as the URL staying put.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/lib/supabase/client"] = `export const supabaseBrowser=()=>({auth:{getSession:async()=>({data:{session:window.__sb.session()}}),onAuthStateChange:(cb)=>{window.__sb.callback(cb);return {data:{subscription:{unsubscribe(){}}}}}}});export const refreshRealtimeAuth=()=>{};export const realtimeReady=()=>Promise.resolve();`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "auth-owner-entry.tsx"), path.join(__dirname, "auth-owner-fixture.ts")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const A = "user-aaaa", B = "user-bbbb";
const ATT = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const X = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__net[f](...args), [fn, a] as [string, any[]]);
const act = (p: Page, fn: "lock" | "global", ...a: any[]) => p.evaluate(([f, args]) => (window as any).__act[f](...args), [fn, a] as [string, any[]]);
const emit = (p: Page, ev: string, id: string, sid: string) => p.evaluate(([e, i, s]) => (window as any).__sb.emit(e, i, s), [ev, id, sid]);
const result = (p: Page, k: string) => p.evaluate((key) => (window as any).__results[key] ?? null, k);
const ident = (p: Page) => p.locator("[data-identity]");
const nets = (p: Page) => X(p, "calls") as Promise<{ path: string }[]>;
const SENTINEL = (id: string) => `kramflow-offline:essentials:${id}:event-1`;
async function open(): Promise<Page> {
  const ctx = await browser!.newContext(); const p = await ctx.newPage(); p.setDefaultTimeout(10_000);
  p.on("pageerror", (e) => console.warn("[owner pageerror]", String(e.stack).slice(0, 600)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#%7B%7D`);
  await expect(ident(p)).toHaveText(A);
  return p;
}
const away = async (p: Page) => p.waitForURL((u) => u.href === "file:///", { timeout: 8_000 }).then(() => true).catch(() => false);
const stays = async (p: Page) => { await p.waitForTimeout(600); return p.url().includes("index.html"); };
async function seed(p: Page, id: string) { await p.evaluate((k) => localStorage.setItem(k, "{}"), SENTINEL(id)); }
const hasSentinel = (p: Page, id: string) => p.evaluate((k) => localStorage.getItem(k) !== null, SENTINEL(id));
const confirmDlg = (p: Page) => p.getByRole("alertdialog");

describe("M1: the real AuthProvider fences every sign-out result by its owner", () => {
  it("same owner (control): a confirmed LOCAL sign-out clears identity and caches and navigates once; a confirmed GLOBAL one does too", async (ctx) => {
    SKIP(ctx);
    let p = await open(); await seed(p, A);
    await act(p, "lock", "L1"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await X(p, "ack", 0);
    expect(await away(p)).toBe(true);
    await p.context().close();
    p = await open();
    await act(p, "global", "G1", A, ATT(1)); await expect.poll(async () => (await nets(p)).length).toBe(1);
    expect((await nets(p))[0].path).toBe("/api/auth/logout-all");
    await X(p, "ack", 0);
    expect(await away(p)).toBe(true);
    await p.context().close();
  });
  it("A -> B: a late LOCAL success for A does not clear B, B's caches or navigate; the same for a late GLOBAL success", async (ctx) => {
    SKIP(ctx);
    for (const kind of ["lock", "global"] as const) {
      const p = await open();
      if (kind === "lock") await act(p, "lock", "K"); else await act(p, "global", "K", A, ATT(2));
      await expect.poll(async () => (await nets(p)).length).toBe(1);
      await emit(p, "SIGNED_IN", B, "sess-b1"); await expect(ident(p)).toHaveText(B); await seed(p, B);
      await X(p, "ack", 0);
      await expect.poll(() => result(p, "K")).not.toBeNull();
      await expect(ident(p)).toHaveText(B);
      expect(await hasSentinel(p, B)).toBe(true);
      expect(await stays(p)).toBe(true);
      await p.context().close();
    }
  });
  it("A -> B -> A: the first A's late result does not touch the second A; a NEW session of the same account is a different owner too", async (ctx) => {
    SKIP(ctx);
    let p = await open();
    await act(p, "global", "K", A, ATT(3)); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await emit(p, "SIGNED_IN", B, "sess-b1"); await emit(p, "SIGNED_IN", A, "sess-a2"); await expect(ident(p)).toHaveText(A); await seed(p, A);
    await X(p, "ack", 0); await expect.poll(() => result(p, "K")).not.toBeNull();
    expect(await hasSentinel(p, A)).toBe(true); expect(await stays(p)).toBe(true); await expect(ident(p)).toHaveText(A);
    await p.context().close();
    p = await open(); // same account, new session
    await act(p, "lock", "K"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await emit(p, "SIGNED_IN", A, "sess-a-NEW"); await seed(p, A);
    await X(p, "ack", 0); await expect.poll(() => result(p, "K")).not.toBeNull();
    await expect(ident(p)).toHaveText(A); expect(await hasSentinel(p, A)).toBe(true); expect(await stays(p)).toBe(true);
    await p.context().close();
  });
  it("a refresh or refocus of the SAME session while the request is in flight does not make the result stale: the owner's own cleanup still applies", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await act(p, "lock", "K"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await emit(p, "TOKEN_REFRESHED", A, "sess-a1"); await emit(p, "SIGNED_IN", A, "sess-a1");
    await X(p, "ack", 0);
    expect(await away(p)).toBe(true);
    await p.context().close();
  });
  it("unmount / remount: a result that arrives after the provider was replaced applies nothing to the new provider", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await act(p, "global", "K", A, ATT(4)); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await p.evaluate(() => (window as any).__remount(false)); await expect(p.locator("[data-unmounted]")).toBeVisible();
    await p.evaluate(() => (window as any).__remount(true)); await expect(ident(p)).toHaveText(A); await seed(p, A);
    await X(p, "ack", 0); await p.waitForTimeout(400);
    expect(await hasSentinel(p, A)).toBe(true); expect(await stays(p)).toBe(true); await expect(ident(p)).toHaveText(A);
    await p.context().close();
  });
  it("a late result after a NEW action: the first (unknown by deadline is simulated by an old owner) cannot apply over the second; the second applies for its own owner", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await act(p, "lock", "OLD"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await emit(p, "SIGNED_IN", B, "sess-b1"); await expect(ident(p)).toHaveText(B); await seed(p, B);
    await act(p, "lock", "NEW"); await expect.poll(async () => (await nets(p)).length).toBe(2);
    await X(p, "ack", 0); // the OLD answer arrives first: nothing happens
    await p.waitForTimeout(400); await expect(ident(p)).toHaveText(B); expect(await hasSentinel(p, B)).toBe(true); expect(await stays(p)).toBe(true);
    await X(p, "ack", 0); // then the NEW one, for B: B's own confirmed sign-out applies
    expect(await away(p)).toBe(true);
    await p.context().close();
  });
  it("refusal, lost answer and wrong acknowledgement apply nothing for the current owner, and report honestly (local: not confirmed; global: refused / unknown)", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seed(p, A);
    await act(p, "lock", "L1"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await X(p, "respond", 0, 500, { ok: false });
    await expect.poll(() => result(p, "L1")).toBe(false);
    await act(p, "lock", "L2"); await expect.poll(async () => (await nets(p)).length).toBe(2);
    await X(p, "respond", 0, 200, { ok: true, scope: "global" }); // a global answer is not the local acknowledgement
    await expect.poll(() => result(p, "L2")).toBe(false);
    await act(p, "lock", "L3"); await expect.poll(async () => (await nets(p)).length).toBe(3);
    await X(p, "respond", 0, 200, { ok: true }); await expect.poll(() => result(p, "L3")).toBe(false);
    await act(p, "global", "G1", A, ATT(5)); await expect.poll(async () => (await nets(p)).length).toBe(4);
    await X(p, "respond", 0, 409, { ok: false }); await expect.poll(() => result(p, "G1")).toMatchObject({ kind: "refused", status: 409 });
    await act(p, "global", "G2", A, ATT(6)); await expect.poll(async () => (await nets(p)).length).toBe(5);
    await X(p, "lose", 0); await expect.poll(() => result(p, "G2")).toMatchObject({ kind: "unknown" });
    await act(p, "global", "G3", A, ATT(7)); await expect.poll(async () => (await nets(p)).length).toBe(6);
    await X(p, "respond", 0, 200, { ok: true, scope: "global", accountId: A, attemptId: ATT(99) }); await expect.poll(() => result(p, "G3")).toMatchObject({ kind: "unknown" });
    await expect(ident(p)).toHaveText(A); expect(await hasSentinel(p, A)).toBe(true); expect(await stays(p)).toBe(true);
    await act(p, "global", "G4", B, ATT(8)); await expect.poll(() => result(p, "G4")).toMatchObject({ kind: "refused", status: 409 }); // another account's id is refused before anything is sent
    expect((await nets(p)).length).toBe(6);
    await p.context().close();
  });
});

describe("M4: the question comes BEFORE any request (real provider, shared by every entry point that calls lock/signOutEverywhere)", () => {
  it("unsaved work: no request until the person decides; Keep editing / Escape / backdrop send NOTHING; Discard local work and sign out sends one and leaves without a second prompt", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seed(p, A);
    await p.evaluate(() => (window as any).__setRisk("unsaved"));
    p.on("dialog", (d) => { void d.dismiss(); }); // a post-mutation Stay/Leave prompt would be dismissed = Stay; it must not even appear
    const before = (await nets(p)).length;
    await act(p, "lock", "K");
    await expect(confirmDlg(p)).toContainText("unsaved changes");
    await expect(confirmDlg(p)).toContainText("not saved or kept anywhere");
    await expect(confirmDlg(p)).not.toContainText(/recover|restore|auto-?saved/i);
    expect((await nets(p)).length).toBe(before);
    await confirmDlg(p).getByRole("button", { name: "Keep editing" }).click(); await expect(confirmDlg(p)).toHaveCount(0);
    await expect.poll(() => result(p, "K")).toBe(true); // nothing to report
    for (const how of ["escape", "backdrop"]) {
      await act(p, "lock", `K-${how}`); await expect(confirmDlg(p)).toBeVisible();
      if (how === "escape") await p.keyboard.press("Escape"); else await p.mouse.click(4, 4);
      await expect(confirmDlg(p)).toHaveCount(0);
    }
    expect((await nets(p)).length).toBe(before); await expect(ident(p)).toHaveText(A); expect(await hasSentinel(p, A)).toBe(true);
    await act(p, "lock", "GO"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(before + 1);
    await X(p, "ack", 0);
    expect(await away(p)).toBe(true); // left for the start page with the unsaved-work prompt bypassed (a second Stay/Leave trap would have kept the page)
    await p.context().close();
  });
  it("a page's own beforeunload warning does not trap the navigation after a confirmed sign-out", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    const seen: string[] = []; p.on("dialog", (d) => { seen.push(d.type()); void d.dismiss(); });
    await p.evaluate(() => { window.addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; }); (window as any).__setRisk("none"); });
    await p.click("body"); // user activation, so the browser may show the prompt
    await act(p, "lock", "K"); await expect.poll(async () => (await nets(p)).length).toBe(1); await X(p, "ack", 0);
    expect(await away(p)).toBe(true); expect(seen).toEqual([]);
    await p.context().close();
  });
  it("sending / unknown risks are worded without any promise to wait, cancel or settle; the global path asks the same question before its request", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    for (const [risk, need] of [["sending", "does not wait for it or cancel it"], ["unknown", "does not settle, cancel or undo it"]] as const) {
      await p.evaluate((r) => (window as any).__setRisk(r), risk);
      await act(p, "global", `G-${risk}`, A, ATT(10)); await expect(confirmDlg(p)).toContainText(need);
      expect((await nets(p)).length).toBe(0);
      await confirmDlg(p).getByRole("button", { name: "Keep editing" }).click();
      await expect.poll(() => result(p, `G-${risk}`)).toMatchObject({ kind: "kept" });
    }
    expect((await nets(p)).length).toBe(0);
    await p.evaluate(() => (window as any).__setRisk("unsaved"));
    await act(p, "global", "G-go", A, ATT(11)); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    await p.context().close();
  });
  it("the question does not outlive its owner: if the account changes while it is open it closes as Keep and sends nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await p.evaluate(() => (window as any).__setRisk("unsaved"));
    await act(p, "lock", "K"); await expect(confirmDlg(p)).toBeVisible();
    await emit(p, "SIGNED_IN", B, "sess-b1");
    await expect(confirmDlg(p)).toHaveCount(0);
    await expect.poll(() => result(p, "K")).toBe(true);
    expect((await nets(p)).length).toBe(0); await expect(ident(p)).toHaveText(B);
    await p.context().close();
  });
  it("clean work is not asked: the request goes straight out", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await act(p, "lock", "K"); await expect.poll(async () => (await nets(p)).length).toBe(1);
    await expect(confirmDlg(p)).toHaveCount(0);
    await p.context().close();
  });
});

// KF-17: local work kept on this device (drafts and queued notes, any event) is asked about by the REAL provider, never sent by a sign-out, and removed only after a CONFIRMED sign-out the person chose with the work in view,
// for that one account only.
const DRAFT = (id: string, ev = "event-1") => `kramflow-draft:records:${id}:${ev}:comment`;
const QUEUE = (id: string, ev = "event-1") => `kramflow-draft:records:${id}:${ev}:queue`;
const QID = "11111111-1111-4111-8111-111111111111";
async function seedWork(p: Page, id: string, state: "queued" | "sending" | "unknown" = "queued") {
  await p.evaluate(([d, q, qid, st]) => {
    localStorage.setItem(d, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "typed" } }));
    localStorage.setItem(q, JSON.stringify({ v: 1, savedAt: Date.now(), data: { entries: [{ id: qid, seq: 1, kind: "comment", data: { body: "waiting" }, createdAt: Date.now(), state: st, note: null }], gone: {} } }));
  }, [DRAFT(id), QUEUE(id), QID, state]);
}
const stored = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kramflow-draft:records:")).sort());
describe("KF-17: sign-out and the work kept on this device (real provider)", () => {
  it("Keep editing sends nothing and removes nothing; Discard sends ONE sign-out request and, only after it is confirmed, removes this account's work in every event and nothing of another account", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A); await p.evaluate(([k]) => localStorage.setItem(k, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "b" } })), [DRAFT(B)]);
    await p.evaluate(([k]) => localStorage.setItem(k, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "other event" } })), [DRAFT(A, "event-2")]);
    const all = await stored(p);
    await act(p, "lock", "K");
    await expect(confirmDlg(p)).toContainText("1 note is waiting to send. It will not be sent when you sign out.");
    await expect(confirmDlg(p)).toContainText("2 unsent drafts");
    await expect(confirmDlg(p)).toContainText("Signing out sends nothing");
    await expect(confirmDlg(p)).not.toContainText(/recover|restore|auto-?saved|will be sent/i);
    expect((await nets(p)).length).toBe(0);
    await confirmDlg(p).getByRole("button", { name: "Keep editing" }).click();
    await expect.poll(() => result(p, "K")).toBe(true);
    expect((await nets(p)).length).toBe(0); expect(await stored(p)).toEqual(all);
    await act(p, "lock", "GO"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    expect((await nets(p))[0].path).toBe("/api/auth/logout");
    expect(await stored(p), "nothing is removed before the server answers").toEqual(all);
    await X(p, "ack", 0);
    expect(await away(p)).toBe(true);
    expect(await stored(p)).toEqual([DRAFT(B)]); // every event and kind of A is gone; B's work is untouched
    await p.context().close();
  });
  it("a sign-out the server does not confirm (refused, lost, wrong scope) removes NOTHING and the person is told it was not confirmed", async (ctx) => {
    SKIP(ctx);
    for (const how of ["refuse", "lose"] as const) {
      const p = await open(); await seedWork(p, A, "unknown");
      const all = await stored(p);
      await act(p, "lock", "K");
      await expect(confirmDlg(p)).toContainText("no confirmed outcome");
      await expect(confirmDlg(p)).toContainText("does not cancel or undo a request that was already sent");
      await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
      await expect.poll(async () => (await nets(p)).length).toBe(1);
      if (how === "refuse") await X(p, "respond", 0, 500, { ok: false }); else await X(p, "lose", 0);
      await expect.poll(() => result(p, "K")).toBe(false); // NOT CONFIRMED is reported to the caller
      expect(await stored(p), "an unconfirmed sign-out discards nothing").toEqual(all);
      await expect(ident(p)).toHaveText(A);
      expect(await stays(p)).toBe(true);
      await p.context().close();
    }
  });
  it("a session that ends by itself (another tab, expiry) discards nothing; and with no local work the request goes straight out", async (ctx) => {
    SKIP(ctx);
    let p = await open(); await seedWork(p, A);
    const all = await stored(p);
    await p.evaluate(() => (window as any).__sb.signedOut());
    await expect(ident(p)).toHaveText("none");
    expect(await stored(p)).toEqual(all);
    await p.context().close();
    p = await open();
    await act(p, "lock", "CLEAN");
    await expect.poll(async () => (await nets(p)).length).toBe(1); await expect(confirmDlg(p)).toHaveCount(0);
    await p.context().close();
  });
  it("(1) work held only on the page is counted WITH the stored work, each item once: the same draft in both is one draft; page-only work is named as lost", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    // The page holds the same draft that is stored (one draft), the same queued note (one note), and one draft the device could not keep.
    await p.evaluate(([qid]) => { (window as any).__live = [{ id: "draft:event-1:comment", state: "draft" }, { id: `note:${qid}`, state: "queued" }, { id: "draft:event-1:task", state: "draft", memoryOnly: true }]; }, [QID]);
    await act(p, "lock", "K");
    const dlg = confirmDlg(p);
    await expect(dlg).toContainText("1 unsent draft on this device.");
    await expect(dlg).toContainText("1 unsent draft exists only on this page: this device could not keep it, so signing out loses it for good.");
    await expect(dlg).toContainText("1 note is waiting to send.");
    await expect(dlg).not.toContainText("2 notes");
    await expect(dlg).not.toContainText("2 unsent drafts");
    await dlg.getByRole("button", { name: "Keep editing" }).click();
    expect((await nets(p)).length).toBe(0);
    await p.context().close();
  });
  it("(2) storage that cannot be read: the question says so (never 'nothing'), page-only work is still counted, Keep editing sends and removes nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    const all = await stored(p);
    await p.evaluate(() => { (window as any).__live = [{ id: "draft:event-1:comment", state: "draft", memoryOnly: true }]; (window as any).__lsDesc = Object.getOwnPropertyDescriptor(window, "localStorage"); Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Access is denied for this document.", "SecurityError"); } }); });
    await act(p, "lock", "K");
    const dlg = confirmDlg(p);
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText("would not say what, if anything, this device keeps for this account");
    await expect(dlg).toContainText("cannot be counted");
    await expect(dlg).toContainText("1 unsent draft exists only on this page");
    await expect(dlg).not.toContainText(/no unsent|nothing (is )?(kept|saved|unsent)/i);
    await dlg.getByRole("button", { name: "Keep editing" }).click();
    await expect.poll(() => result(p, "K")).toBe(true);
    expect((await nets(p)).length).toBe(0);
    await p.evaluate(() => { Object.defineProperty(window, "localStorage", (window as any).__lsDesc); });
    expect(await stored(p)).toEqual(all);
    await p.context().close();
  });
  it("(2b) storage that cannot be read with NOTHING on any page is still a question, not a silent sign-out", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await p.evaluate(() => { Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("denied", "SecurityError"); } }); });
    await act(p, "lock", "K");
    await expect(confirmDlg(p)).toContainText("would not say what, if anything");
    expect((await nets(p)).length).toBe(0);
    await confirmDlg(p).getByRole("button", { name: "Keep editing" }).click();
    await p.context().close();
  });
  it("(4a) newer work stored while the sign-out is pending goes with the confirmed discard, and stays when the sign-out is refused; nothing is written after", async (ctx) => {
    SKIP(ctx);
    for (const how of ["confirm", "refuse"] as const) {
      const p = await open(); await seedWork(p, A);
      await p.evaluate(([k]) => localStorage.setItem(k, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "B's" } })), [DRAFT(B)]);
      await act(p, "lock", "K"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
      await expect.poll(async () => (await nets(p)).length).toBe(1);
      await p.evaluate(([k]) => localStorage.setItem(k, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "typed while pending" } })), [DRAFT(A, "event-9")]);
      if (how === "confirm") { await X(p, "ack", 0); expect(await away(p)).toBe(true); expect(await stored(p)).toEqual([DRAFT(B)]); }
      else { await X(p, "respond", 0, 500, { ok: false }); await expect.poll(() => result(p, "K")).toBe(false); expect(await stored(p)).toContain(DRAFT(A, "event-9")); expect(await stored(p)).toContain(DRAFT(A)); }
      await p.context().close();
    }
  });
  it("(4b) the account changes before the acknowledgement arrives: the old completion applies nothing, erases nothing of the new account, and does not navigate", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    await p.evaluate(([k]) => localStorage.setItem(k, JSON.stringify({ v: 1, savedAt: Date.now(), data: { body: "B's own work" } })), [DRAFT(B)]);
    await act(p, "lock", "K"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    const all = await stored(p);
    await emit(p, "SIGNED_IN", B, "sess-b1"); // another tab signed in as B while A's request was out
    await expect(ident(p)).toHaveText(B);
    await X(p, "ack", 0); // A's old acknowledgement now arrives
    expect(await stays(p)).toBe(true);
    await expect(ident(p)).toHaveText(B);
    expect(await stored(p), "nothing of B was erased, and A's work was not discarded under B").toEqual(all);
    await p.context().close();
  });
  it("(6) storage that refuses the removal after a CONFIRMED sign-out: the person is told, in words, what is left; the page then leaves", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    await act(p, "lock", "K"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    await p.evaluate(() => { const orig = Storage.prototype.removeItem; Storage.prototype.removeItem = function (k: string) { if (String(k).includes(":comment")) throw new DOMException("quota", "QuotaExceededError"); return orig.call(this, k); }; });
    await X(p, "ack", 0);
    const notice = p.getByRole("alertdialog").filter({ hasText: "Signed out, but some work is still on this device" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("could not remove all of this account's unsent work");
    await expect(notice).toContainText("does not show it to anyone who signs in here");
    await expect(notice).toContainText("It is not encrypted");
    expect(await stays(p), "the page waits until the person has read it").toBe(true);
    await notice.getByRole("button", { name: "OK" }).click();
    expect(await away(p)).toBe(true);
    // The page the person lands on still carries the warning (the navigation is a seam here, so the landing page is the same app, signed out, mounted afresh).
    await p.goto(`file://${path.join(prepared.dir, "index.html")}#signedout`); // the landing page: a fresh document of the app, nobody signed in, the same tab
    await expect(ident(p)).toHaveText("none");
    const landed = p.locator("[data-discard-notice]");
    await expect(landed).toBeVisible();
    await expect(landed).toContainText("Signed out, but some work is still on this device");
    await expect(landed).toContainText("not encrypted");
    expect(await p.locator("body").innerText()).not.toContain(`${A}`); // no account named
    await landed.getByRole("button", { name: "Dismiss" }).click();
    await expect(landed).toHaveCount(0);
    await p.reload(); await expect(ident(p)).toHaveText("none");
    await expect(landed).toHaveCount(0); // dismissed means dismissed
    await p.context().close();
  });
  it("(6c) removal failed and the warning's own storage refused too: the warning shown before leaving is all there is, and the page still leaves after it", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    await act(p, "lock", "K"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    await p.evaluate(() => {
      const orig = Storage.prototype.removeItem; Storage.prototype.removeItem = function (k: string) { if (String(k).includes(":comment")) throw new DOMException("quota", "QuotaExceededError"); return orig.call(this, k); };
      Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new DOMException("denied", "SecurityError"); } });
    });
    await X(p, "ack", 0);
    const notice = p.getByRole("alertdialog").filter({ hasText: "Signed out, but some work is still on this device" });
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "OK" }).click();
    expect(await away(p)).toBe(true);
    await p.context().close();
  });
  it("(3b) the page that started a discarding sign-out takes no edits while the answer is awaited; a refusal, a lost acknowledgement and an expiry all lift it, a confirmation leaves", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A);
    const pend = () => p.evaluate(() => (window as any).__discardPending() as boolean);
    expect(await pend()).toBe(false);
    await act(p, "lock", "K"); expect(await pend(), "asking the question does not hold the page").toBe(false);
    await confirmDlg(p).getByRole("button", { name: "Keep editing" }).click(); expect(await pend()).toBe(false);
    for (const [i, how] of (["refuse", "lose"] as const).entries()) {
      await act(p, "lock", `K${i}`); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
      await expect.poll(async () => (await nets(p)).length).toBe(i + 1);
      expect(await pend(), "held while the answer is awaited").toBe(true);
      if (how === "refuse") await X(p, "respond", 0, 500, { ok: false }); else await X(p, "lose", 0);
      await expect.poll(() => result(p, `K${i}`)).toBe(false);
      expect(await pend(), `lifted after a ${how}`).toBe(false);
    }
    await act(p, "lock", "K9"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(3);
    expect(await pend()).toBe(true);
    await X(p, "ack", 0);
    expect(await away(p), "a confirmation leaves the page; the hold ends with it").toBe(true);
    await p.context().close();
  });
  it("(6b) a lost acknowledgement leaves the work, and a session that then turns out to be over (expiry) shows no identity and still discards nothing", async (ctx) => {
    SKIP(ctx);
    const p = await open(); await seedWork(p, A, "unknown");
    const all = await stored(p);
    await act(p, "lock", "K"); await confirmDlg(p).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect.poll(async () => (await nets(p)).length).toBe(1);
    await X(p, "lose", 0);
    await expect.poll(() => result(p, "K")).toBe(false);
    expect(await stored(p)).toEqual(all);
    await p.evaluate(() => (window as any).__sb.signedOut()); // the session was in fact over
    await expect(ident(p)).toHaveText("none");
    expect(await stored(p), "retained, not discarded: the person never got to choose it").toEqual(all);
    await p.context().close();
  });
});
