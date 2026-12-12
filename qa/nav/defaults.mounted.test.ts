// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__defaults, window.__nav, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// Settings 02: Defaults and ownership through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (the account-defaults and
// optional-details answers, the ownership report and every failure) is scripted in qa/nav/defaults-fixture.ts. Fixture-level proof of the page's behaviour: NOT the real routes or database.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared;
let strictApp: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "defaults-fixture.ts"));
  ({ browser, skipReason, dir } = prepared);
  strictApp = await prepare("../nav/entry-settings-strict.tsx", path.join(__dirname, "defaults-fixture.ts"));
}, 180_000);
afterAll(async () => { await prepared?.close(); await strictApp?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const D = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__defaults[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
// Settings UI slice 02: the record sources are a disclosure, closed until opened. The source assertions below are unchanged; they open it first.
const openSources = async (page: Page) => { const d = page.locator("[data-sources]"); await d.waitFor(); if ((await d.getAttribute("open")) === null) await d.locator("> summary").click(); };
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, waitReady = true): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[defaults pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByLabel("Event name", { exact: true }).waitFor();
  await goTo(p, "Defaults and ownership");
  await openSources(p);
  if (waitReady) { await p.locator("[data-account-defaults][data-load='ready']").waitFor({ timeout: 8000 }).catch(() => {}); await p.locator("[data-meta-details][data-load='ready']").waitFor({ timeout: 8000 }).catch(() => {}); }
  return p;
}
const ref = (p: Page) => p.getByLabel("Client reference", { exact: true });
const notes = (p: Page) => p.getByLabel("Notes", { exact: true });
const saveMeta = (p: Page) => p.getByRole("button", { name: "Save details", exact: true });
const saveAcct = (p: Page) => p.getByRole("button", { name: "Save defaults", exact: true });
const aStatus = (p: Page) => p.locator("[data-account-status]");
const mStatus = (p: Page) => p.locator("[data-meta-status]");
const tz = (p: Page) => p.getByRole("button", { name: /^Default time zone:/ });
const fmt = (p: Page) => p.getByRole("button", { name: /^Default clock format:/ });
async function pick(p: Page, trigger: ReturnType<typeof tz>, name: string | RegExp) { await trigger.click(); await p.getByRole("option", { name }).first().click(); }
const attempts = (p: Page) => p.locator("[data-defaults-notices] [data-mutation-attempt]");

describe("Defaults and ownership through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[defaults mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  describe("positive controls: ordinary enabled saves work", () => {
    it("account defaults: reads, edits, saves with the baseline version, shows Saved and refreshes the event clock for a time zone change", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(tz(p)).toContainText("America/Phoenix");
      await expect(aStatus(p)).toHaveText("No unsaved changes");
      await expect(saveAcct(p)).toBeDisabled(); // a confirmed unchanged form
      await pick(p, tz(p), /^UTC$/);
      await expect(aStatus(p)).toHaveText("Unsaved changes");
      await saveAcct(p).click();
      await expect(p.getByText("Account defaults saved.", { exact: true })).toBeVisible();
      await expect(aStatus(p)).toHaveText("Saved");
      const puts = await D(p, "puts");
      expect(puts).toHaveLength(1);
      expect(puts[0].body).toEqual({ timezone: "UTC", timeFormat: "12h", expected_version: 3 });
      expect((await D(p, "account")).version).toBe(4);
      expect(await p.evaluate(() => (window as any).__nav.refreshes)).toBeGreaterThanOrEqual(1);
      await expect(saveAcct(p)).toBeDisabled();
      await pick(p, tz(p), /^No default$/); // an explicit clear is null, from the NEW version
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      expect((await D(p, "puts"))[1].body).toEqual({ timezone: null, timeFormat: "12h", expected_version: 4 });
      await p.close();
    });
    it("a clock-format-only change is saved but does not re-resolve the event clock (it only affects events created from now on)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const before = await p.evaluate(() => (window as any).__nav.refreshes);
      await pick(p, fmt(p), /^24-hour/);
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      expect(await p.evaluate(() => (window as any).__nav.refreshes)).toBe(before);
      await expect(p.getByText(/Copied into events you create from now on/)).toBeVisible();
      await p.close();
    });
    it("optional details: reads, edits, saves against the object as read, and the canonical stored value becomes the baseline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(ref(p)).toHaveValue("Stored reference");
      await expect(saveMeta(p)).toBeDisabled();
      await ref(p).fill("  NEW REF  ");
      await saveMeta(p).click();
      await expect(p.getByText("Optional details saved.", { exact: true })).toBeVisible();
      await expect(mStatus(p)).toHaveText("Saved");
      await expect(ref(p)).toHaveValue("NEW REF");
      const patches = await D(p, "patches");
      expect(patches).toHaveLength(1);
      expect(patches[0].baseline).toEqual({ clientRef: "Stored reference", labels: ["gala"] });
      await ref(p).fill("SECOND");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saved");
      expect((await D(p, "patches"))[1].baseline).toMatchObject({ clientRef: "NEW REF" });
      await p.close();
    });
    it("a never-set (null) metadata column reads and saves from a null baseline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ metaNull: true });
      await expect(ref(p)).toHaveValue("");
      await ref(p).fill("first");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saved");
      expect((await D(p, "patches"))[0].baseline).toBeNull();
      await p.close();
    });
  });

  describe("reads: explicit, bounded, validated, retryable", () => {
    for (const mode of ["error", "malformed", "partial", "denied"] as const) {
      it(`account defaults ${mode}: nothing editable, a stated reason, read-only retry recovers; no write was sent`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ acctRead: mode }, undefined, false);
        await expect(p.locator("[data-account-defaults] [data-read-failed]")).toBeVisible({ timeout: 10000 });
        await expect(tz(p)).toHaveCount(0);
        await expect(saveAcct(p)).toHaveCount(0);
        if (mode === "denied") { await expect(p.locator("[data-account-defaults]").getByRole("button", { name: "Read it again" })).toHaveCount(0); await p.close(); return; }
        await D(p, "mode", "acctRead", "ok");
        await p.locator("[data-account-defaults]").getByRole("button", { name: "Read it again" }).click();
        await expect(tz(p)).toContainText("America/Phoenix");
        expect(await D(p, "puts")).toHaveLength(0);
        await p.close();
      });
    }
    it("account defaults not installed: said plainly, not an error and not an empty form", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ acctRead: "off" }, undefined, false);
      await expect(p.getByText("Account defaults aren't enabled on this database yet.")).toBeVisible();
      await expect(tz(p)).toHaveCount(0);
      await p.close();
    });
    it("a read that never answers is bounded: an actionable error after the deadline, then recovery (account and optional details are independent)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ acctRead: "hang", metaRead: "hold" }, undefined, false);
      await expect(p.locator("[data-account-defaults]").getByRole("alert")).toContainText(/took too long/, { timeout: 12000 });
      await expect(p.locator("[data-meta-details]").getByRole("alert")).toContainText(/took too long/, { timeout: 12000 });
      await D(p, "mode", "acctRead", "ok");
      await D(p, "mode", "metaRead", "ok");
      await p.locator("[data-account-defaults]").getByRole("button", { name: "Read it again" }).click();
      await expect(tz(p)).toBeVisible();
      await expect(p.locator("[data-meta-details] [data-read-failed]")).toBeVisible(); // the other section is unaffected until retried
      await p.locator("[data-meta-details]").getByRole("button", { name: "Read it again" }).click();
      await expect(ref(p)).toHaveValue("Stored reference");
      await p.close();
    });
    it("optional details: a partial event body is an incomplete-read error; a column that is not installed says so", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ metaRead: "partial" }, undefined, false);
      await expect(p.locator("[data-meta-details] [data-read-failed='invalid']")).toBeVisible({ timeout: 10000 });
      await expect(ref(p)).toHaveCount(0);
      const q = await open({ metaRead: "off" }, undefined, false);
      await expect(q.getByText("Event details aren't enabled on this database yet.")).toBeVisible({ timeout: 10000 });
      await p.close(); await q.close();
    });
    it("only one read per resource is made while it is under way, and nothing is read before the section is first opened", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
      await p.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ownMode: "hold" }))}`);
      await p.getByLabel("Event name", { exact: true }).waitFor();
      expect(await D(p, "gets")).toEqual([]);
      await goTo(p, "Defaults and ownership");
      await expect(p.locator("[data-ownership]")).toContainText("Loading");
      await goTo(p, "Auditoriums"); await goTo(p, "Defaults and ownership");
      await openSources(p);
      expect((await D(p, "gets")).filter((g: string) => g === "ownership")).toHaveLength(1);
      await D(p, "release", "own");
      await expect(p.locator("[data-group='people']")).toBeVisible();
      await p.close();
    });
  });

  describe("drafts and unresolved saves survive section browsing", () => {
    it("both drafts survive Defaults -> another section -> Defaults and are still unsaved and saveable", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await ref(p).fill("UNSAVED CURRENT REFERENCE");
      await pick(p, tz(p), /^UTC$/);
      await goTo(p, "Event Details");
      await goTo(p, "Navigation");
      await goTo(p, "Defaults and ownership");
      await expect(ref(p)).toHaveValue("UNSAVED CURRENT REFERENCE");
      await expect(tz(p)).toContainText("UTC");
      await expect(mStatus(p)).toHaveText("Unsaved changes");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saved");
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      await p.close();
    });
    it("an unknown save keeps the draft, stays as a notice on EVERY section, sends nothing again, and its check is an observation", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ acctSave: "corrupt" });
      await pick(p, tz(p), /^UTC$/);
      await saveAcct(p).click();
      await expect(attempts(p)).toHaveCount(1);
      await expect(aStatus(p)).toContainText("Not confirmed");
      await expect(saveAcct(p)).toBeDisabled();
      await goTo(p, "Auditoriums");
      await expect(attempts(p)).toHaveCount(1); // still on the page, on another section
      await goTo(p, "Event Details");
      await expect(attempts(p)).toHaveCount(1);
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await expect(attempts(p)).toContainText("These match the values from before your change");
      await expect(attempts(p)).toContainText("cannot tell whether your request was applied");
      expect(await attempts(p).innerText()).not.toMatch(/has not been applied|nothing was applied|safe to/i);
      await p.waitForTimeout(300);
      expect(await D(p, "puts")).toHaveLength(1);
      await goTo(p, "Defaults and ownership");
      await expect(tz(p)).toContainText("UTC"); // the draft is kept
      await p.close();
    });
  });

  describe("saves: strict confirmation, unknown outcomes, late answers", () => {
    for (const mode of ["ok-only", "partial-ack", "wrong-version", "corrupt", "server500", "lost"] as const) {
      it(`account defaults, ${mode}: never "saved"; the outcome is unknown, the draft stays, nothing is resent, the clock is not refreshed`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ acctSave: mode });
        const before = await p.evaluate(() => (window as any).__nav.refreshes);
        await pick(p, tz(p), /^UTC$/);
        await saveAcct(p).click();
        await expect(p.locator("[data-mutation-attempt='account-defaults'][data-phase='unknown']")).toBeVisible();
        await expect(p.getByText("Account defaults saved.", { exact: true })).toHaveCount(0);
        await expect(aStatus(p)).not.toHaveText("Saved");
        await p.waitForTimeout(300);
        expect(await D(p, "puts")).toHaveLength(1);
        expect(await p.evaluate(() => (window as any).__nav.refreshes)).toBe(before);
        await expect(tz(p)).toContainText("UTC");
        await p.close();
      });
    }
    for (const mode of ["corrupt", "partial-ack", "lost", "server500"] as const) {
      it(`optional details, ${mode}: unknown, never "saved", the draft stays`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ metaSave: mode });
        await ref(p).fill("Attempt");
        await saveMeta(p).click();
        await expect(p.locator("[data-mutation-attempt='event-metadata'][data-phase='unknown']")).toBeVisible();
        await expect(p.getByText("Optional details saved.", { exact: true })).toHaveCount(0);
        await expect(ref(p)).toHaveValue("Attempt");
        expect(await D(p, "patches")).toHaveLength(1);
        await p.close();
      });
    }
    it("a double press sends one request; typing after Save survives the late answer, which marks only the sent revision", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ metaSave: "hold" });
      await ref(p).fill("Sent");
      await saveMeta(p).dblclick();
      await p.waitForTimeout(200);
      expect(await D(p, "patches")).toHaveLength(1);
      await expect(mStatus(p)).toHaveText("Saving…");
      await notes(p).fill("typed while saving");
      await D(p, "finish");
      await expect(p.getByText("Optional details saved.", { exact: true })).toBeVisible();
      await expect(notes(p)).toHaveValue("typed while saving");
      await expect(ref(p)).toHaveValue("Sent");
      await expect(mStatus(p)).toHaveText("Unsaved changes");
      await p.close();
    });
    it("validation: errors sit beside the field, an accessible summary lists them, Save is disabled, the input is kept", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const brand = p.getByLabel("Brand colour", { exact: true });
      await brand.fill("red");
      await notes(p).fill("n".repeat(501).slice(0, 500));
      await expect(saveMeta(p)).toBeDisabled();
      await expect(brand).toHaveAttribute("aria-invalid", "true");
      const summary = p.locator("[data-meta-details] [data-error-summary]");
      await expect(summary).toContainText("1 field needs attention");
      await expect(summary).toContainText("Brand colour");
      await expect(brand).toHaveValue("red");
      expect(await D(p, "patches")).toHaveLength(0);
      await p.close();
    });
  });

  describe("stale writes: review, keep my edits, use stored values", () => {
    it("account defaults: a stale save is a conflict showing both sides; keep my edits keeps only what I changed; a deliberate second save succeeds", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await pick(p, tz(p), /^UTC$/);
      await D(p, "setAccount", "user-aaaa", { timeFormat: "24h" }); // another session changed the clock format
      await saveAcct(p).click();
      const c = p.locator("[data-account-defaults] [data-conflict]");
      await expect(c).toBeVisible();
      await expect(c).toContainText("You did not change this");
      await expect(tz(p)).toContainText("UTC");
      expect(await D(p, "puts")).toHaveLength(1);
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(tz(p)).toContainText("UTC");
      await expect(fmt(p)).toContainText("24-hour");
      expect(await D(p, "puts")).toHaveLength(1); // nothing automatic
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      expect(await D(p, "account")).toMatchObject({ defaults: { timezone: "UTC", timeFormat: "24h" }, version: 5 });
      await p.close();
    });
    it("optional details: a conflict arriving after newer typing keeps the CURRENT draft; Use the stored values replaces everything on purpose", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ metaSave: "hold409" });
      await ref(p).fill("SENT A");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saving…");
      await ref(p).fill("NEWER B");
      await notes(p).fill("NEWER NOTES");
      await D(p, "setMeta", { clientRef: "Other ref", labels: ["x"], locationDetail: "Other place" });
      await D(p, "release409");
      await expect(p.locator("[data-meta-details] [data-conflict]")).toBeVisible();
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(ref(p)).toHaveValue("NEWER B");
      await expect(notes(p)).toHaveValue("NEWER NOTES");
      await expect(p.getByLabel("Location detail", { exact: true })).toHaveValue("Other place"); // untouched by me: the stored value
      expect(await D(p, "patches")).toHaveLength(1);
      await p.close();
      const q = await open({ metaSave: "hold409" });
      await ref(q).fill("Mine");
      await saveMeta(q).click();
      await D(q, "setMeta", { clientRef: "Theirs" });
      await D(q, "release409");
      await expect(q.locator("[data-meta-details] [data-conflict]")).toBeVisible();
      await q.getByRole("button", { name: "Use the stored values" }).click();
      await expect(ref(q)).toHaveValue("Theirs");
      await expect(mStatus(q)).toHaveText("No unsaved changes");
      await q.close();
    });
  });

  describe("account and event boundaries", () => {
    it("A -> B -> A: an unknown save and its check text of account A never appear for B, B can save, and A coming back gets a clean slate", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ acctSave: "lost" });
      await pick(p, tz(p), /^UTC$/);
      await saveAcct(p).click();
      await expect(attempts(p)).toHaveCount(1);
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await expect(attempts(p)).toContainText("The server shows time zone UTC");
      await D(p, "mode", "acctSave", "ok");
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(tz(p)).toContainText("Asia/Kolkata"); // B's own defaults
      await expect(attempts(p)).toHaveCount(0);
      await expect(p.locator("body")).not.toContainText("The server shows time zone UTC");
      await pick(p, fmt(p), /^12-hour/);
      await expect(saveAcct(p)).toBeEnabled(); // not blocked by A's unresolved attempt
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      await D(p, "as", "user-aaaa");
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(attempts(p)).toHaveCount(0);
      await expect(aStatus(p)).toHaveText("No unsaved changes");
      await p.close();
    });
    it("a drafted optional-details text is gone for another account; a send still in flight for A answers into nothing under B (no toast, no refresh, no block)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ metaSave: "hold" });
      await ref(p).fill("A PRIVATE DRAFT");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saving…");
      await D(p, "mode", "metaSave", "ok");
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(ref(p)).toHaveValue("Stored reference");
      await expect(p.locator("body")).not.toContainText("A PRIVATE DRAFT");
      await ref(p).fill("B typing");
      await D(p, "finish"); // A's held request answers (and was applied) - nothing may happen to B
      await p.waitForTimeout(400);
      await expect(p.getByText("Optional details saved.", { exact: true })).toHaveCount(0);
      await expect(ref(p)).toHaveValue("B typing");
      await expect(mStatus(p)).toHaveText("Unsaved changes");
      await expect(saveMeta(p)).toBeEnabled();
      await p.evaluate(() => (window as any).__setUser(null)); // sign-out
      await expect(attempts(p)).toHaveCount(0);
      await p.close();
    });
    it("a read-only check still in flight for A answers into nothing once B is signed in", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ acctSave: "lost" });
      await pick(p, tz(p), /^UTC$/);
      await saveAcct(p).click();
      await D(p, "mode", "acctRead", "hang");
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await D(p, "mode", "acctRead", "ok");
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(tz(p)).toContainText("Asia/Kolkata");
      await expect(attempts(p)).toHaveCount(0);
      await p.close();
    });
  });

  describe("leaving Settings with unsaved defaults", () => {
    it("typed text in Defaults asks before a link leaves; a pristine form leaves normally; one history entry is owned while at risk", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<a id="probe-link" href="/e/event-1/operator">Console</a>'));
      const intercepted = await p.evaluate(() => new Promise<boolean>((res) => { const l = (e: Event) => { res(e.defaultPrevented); e.preventDefault(); document.removeEventListener("click", l, true); }; document.addEventListener("click", l, true); document.getElementById("probe-link")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); }));
      expect(intercepted).toBe(false);
      await ref(p).fill("Do not lose me");
      expect(await p.evaluate(() => JSON.stringify(history.state))).toContain("kfCueEditor");
      await p.locator("#probe-link").click();
      await expect(p.getByRole("alertdialog")).toContainText("Nothing has been sent");
      await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
      await expect(ref(p)).toHaveValue("Do not lose me");
      await mStatus(p).waitFor();
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saved");
      await expect.poll(() => p.evaluate(() => JSON.stringify(history.state))).not.toContain("kfCueEditor");
      await p.close();
    });
  });

  describe("ownership report: unavailable is not empty", () => {
    it("readiness not enabled: people, equipment and media are labelled Not enabled and never 'Nothing recorded yet'; the plan fact stays", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ ownMode: "off" });
      for (const g of ["people", "inventory", "media"]) {
        await expect(p.locator(`[data-group='${g}']`)).toHaveAttribute("data-available", "false");
        await expect(p.locator(`[data-group='${g}']`)).toContainText("Not enabled");
        await expect(p.locator(`[data-group='${g}']`)).not.toContainText("Nothing recorded yet");
      }
      await expect(p.locator("[data-group='cues']")).toContainText("KramFlow owns the plan");
      await p.close();
    });
    it("enabled and empty reads 'Nothing recorded yet'; links are http(s) only with safe attributes; malformed groups are an error, not a crash; a failed refresh keeps the last list with a stale label", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ links: true });
      await expect(p.locator("[data-group='inventory']")).toContainText("Nothing recorded yet.");
      const links = p.locator("[data-ownership] a");
      await expect(links).toHaveCount(1);
      await expect(links.first()).toHaveAttribute("href", "https://example.com/sheet?x=1");
      await expect(links.first()).toHaveAttribute("target", "_blank");
      await expect(links.first()).toHaveAttribute("rel", /noopener/);
      await expect(links.first()).toHaveAttribute("rel", /noreferrer/);
      expect(await p.locator("[data-ownership]").innerHTML()).not.toContain("javascript:");
      await D(p, "mode", "ownMode", "error");
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(p.locator("[data-stale]")).toBeVisible();
      await expect(p.locator("[data-group='people']")).toBeVisible(); // the last good list is kept, labelled
      await p.close();
      const q = await open({ ownMode: "malformed" }, undefined, false);
      await expect(q.locator("[data-ownership] [data-read-failed='invalid']")).toBeVisible({ timeout: 10000 });
      await q.close();
    });
  });

  describe("React Strict Mode", () => {
    async function openStrict(cfg: Record<string, unknown> = {}): Promise<Page> {
      const p = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(`file://${path.join(strictApp.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
      await p.getByLabel("Event name", { exact: true }).waitFor();
      await goTo(p, "Defaults and ownership");
      await p.locator("[data-account-defaults][data-load='ready']").waitFor({ timeout: 8000 });
      await p.locator("[data-meta-details][data-load='ready']").waitFor({ timeout: 8000 });
      (p as unknown as { __errors: string[] }).__errors = errors;
      return p;
    }
    it("reads, drafts, saves and an unknown outcome behave the same under Strict Mode, with no page errors and one request each", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await openStrict();
      await ref(p).fill("STRICT DRAFT");
      await goTo(p, "Navigation");
      await goTo(p, "Defaults and ownership");
      await expect(ref(p)).toHaveValue("STRICT DRAFT");
      await saveMeta(p).click();
      await expect(mStatus(p)).toHaveText("Saved");
      expect(await D(p, "patches")).toHaveLength(1);
      await D(p, "mode", "acctSave", "corrupt");
      await pick(p, tz(p), /^UTC$/);
      await saveAcct(p).click();
      await expect(p.locator("[data-mutation-attempt='account-defaults'][data-phase='unknown']")).toBeVisible();
      await p.waitForTimeout(300);
      expect(await D(p, "puts")).toHaveLength(1);
      expect((p as unknown as { __errors: string[] }).__errors).toEqual([]);
      await p.close();
    });
    it("an account switch under Strict Mode still isolates drafts and attempts (A -> B -> A)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await openStrict({ acctSave: "lost" });
      await pick(p, tz(p), /^UTC$/);
      await saveAcct(p).click();
      await expect(attempts(p)).toHaveCount(1);
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(tz(p)).toContainText("Asia/Kolkata");
      await expect(attempts(p)).toHaveCount(0);
      await D(p, "as", "user-aaaa");
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(attempts(p)).toHaveCount(0);
      expect((p as unknown as { __errors: string[] }).__errors).toEqual([]);
      await p.close();
    });
  });

  describe("ownership refresh: access refusal clears, transient failure keeps (retest F1)", () => {
    // Client-only: a component transport fixture (qa/nav/defaults-fixture.ts) answers the ownership read; no real revocation or authorization is claimed here.
    const box = (p: Page) => p.locator("[data-ownership]");
    const refresh = (p: Page) => box(p).getByRole("button", { name: "Refresh", exact: true });
    const noWrites = async (p: Page) => { expect(await D(p, "puts")).toHaveLength(0); expect(await D(p, "patches")).toHaveLength(0); };
    for (const [status, mode, text] of [[401, "denied401", /no longer have access/], [403, "denied403", /no longer have access/], [404, "denied404", /couldn't be found/]] as const) {
      it(`${status} on a refresh after a successful load: source names and links are gone at once, the refusal (not 'out of date') is shown, nothing to retry, no writes`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ links: true });
        await expect(box(p).getByRole("link", { name: "source link" })).toHaveCount(1);
        await expect(box(p)).toContainText("Sheet X");
        await D(p, "mode", "ownMode", mode);
        await refresh(p).click();
        await expect(box(p).locator("[data-read-failed]")).toBeVisible();
        await expect(box(p).locator("[data-read-failed]")).toContainText(text);
        await expect(box(p).getByRole("link")).toHaveCount(0);
        await expect(box(p)).not.toContainText("Sheet X");
        await expect(box(p).locator("[data-group]")).toHaveCount(0);
        await expect(box(p).locator("[data-stale]")).toHaveCount(0);
        await expect(box(p).getByRole("button", { name: "Read it again" })).toHaveCount(0);
        await expect(refresh(p)).toHaveCount(0);
        await noWrites(p);
        await p.close();
      });
    }
    it("a denial on the FIRST read shows the same refusal state with no data and no retry", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ ownMode: "denied403", links: true }, undefined, false);
      await expect(box(p).locator("[data-read-failed='denied']")).toBeVisible({ timeout: 10000 });
      await expect(box(p).locator("[data-group]")).toHaveCount(0);
      await expect(box(p).getByRole("link")).toHaveCount(0);
      await expect(box(p).getByRole("button", { name: "Read it again" })).toHaveCount(0);
      await noWrites(p);
      await p.close();
    });
    for (const [mode, label] of [["error", "a 5xx"], ["malformed", "a malformed answer"], ["hang", "a read that never answers (the 8 s deadline)"]] as const) {
      it(`${label} on a refresh is transient: the same context's last list stays, labelled out of date, with a way to refresh again; then a fresh validated answer replaces it`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ links: true });
        await expect(box(p)).toContainText("Sheet X");
        await D(p, "mode", "ownMode", mode);
        await refresh(p).click();
        await expect(box(p).locator("[data-stale]")).toBeVisible({ timeout: 12000 });
        await expect(box(p).locator("[data-stale]")).toContainText("last list that was read");
        await expect(box(p)).toContainText("Sheet X");
        await expect(box(p).getByRole("link", { name: "source link" })).toHaveCount(1);
        await expect(box(p).locator("[data-read-failed]")).toHaveCount(0);
        await expect(refresh(p)).toBeEnabled();
        // recovery: a fresh validated answer (a different list, so it cannot be the old one) clears the label
        await D(p, "mode", "ownMode", "ok");
        await D(p, "mode", "links", false);
        await refresh(p).click();
        await expect(box(p).locator("[data-stale]")).toHaveCount(0);
        await expect(box(p).getByRole("link")).toHaveCount(0); // the fresh answer has no links
        await noWrites(p);
        await p.close();
      });
    }
    it("a transient failure and then a refusal: the kept list is cleared when the refusal is processed", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ links: true });
      await D(p, "mode", "ownMode", "error");
      await refresh(p).click();
      await expect(box(p).locator("[data-stale]")).toBeVisible();
      await D(p, "mode", "ownMode", "denied403");
      await refresh(p).click();
      await expect(box(p).locator("[data-read-failed='denied']")).toBeVisible();
      await expect(box(p)).not.toContainText("Sheet X");
      await expect(box(p).locator("[data-stale]")).toHaveCount(0);
      await p.close();
    });
    it("context switch: another account never sees the previous account's list or its refusal, and an older held answer cannot restore anything", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ links: true });
      await D(p, "mode", "ownMode", "hold");
      await refresh(p).click(); // A's refresh is under way and never answers on its own
      await D(p, "mode", "ownMode", "ok");
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(box(p)).toContainText("Sheet B"); // B's own list
      await expect(box(p)).not.toContainText("Sheet X");
      await D(p, "release", "own"); // A's held answer finally arrives (a success with A's data)
      await p.waitForTimeout(400);
      await expect(box(p)).toContainText("Sheet B");
      await expect(box(p)).not.toContainText("Sheet X");
      // and a refusal for A does not leak into B either
      await D(p, "mode", "ownMode", "denied403");
      await D(p, "as", "user-aaaa");
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(box(p).locator("[data-read-failed='denied']")).toBeVisible({ timeout: 10000 });
      await expect(box(p)).not.toContainText("Sheet B");
      await D(p, "mode", "ownMode", "ok");
      await D(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(box(p)).toContainText("Sheet B");
      await expect(box(p).locator("[data-read-failed]")).toHaveCount(0);
      await noWrites(p);
      await p.close();
    });
    it("reads never overlap: Refresh is disabled while one is under way, so an older success cannot land after a newer refusal in one context", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ links: true });
      await D(p, "mode", "ownMode", "hold");
      await refresh(p).click();
      await expect(refresh(p)).toBeDisabled();
      await p.keyboard.press("Enter");
      expect((await D(p, "gets")).filter((g: string) => g === "ownership")).toHaveLength(2); // the first load and this one; no third
      await D(p, "mode", "ownMode", "ok");
      await D(p, "release", "own");
      await expect(refresh(p)).toBeEnabled();
      await p.close();
    });
  });

  describe("copy", () => {
    it("Event Details: 'Data sources and updates' states the real scope and timing; no 'who wins'; the replacement warning stays", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await goTo(p, "Event Details");
      const summary = p.getByText("Data sources and updates", { exact: true });
      await summary.click();
      const body = p.locator("details").filter({ hasText: "Data sources and updates" });
      await expect(body).toContainText("Approved data is copied into KramFlow once and replaces the scope named above");
      await expect(body).toContainText("Nothing keeps syncing from the file or document afterwards");
      await expect(body).toContainText("Whole sessions named in the file: their cues are REPLACED");
      await expect(body).toContainText("Off. Nothing is sent to any device from here today.");
      await expect(p.locator("body")).not.toContainText(/who wins|KramFlow wins|imported file wins|Where your data comes from/i);
      await p.close();
    });
    it("Defaults headings explain account defaults and data sources without implying a transfer of the event owner", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(p.getByRole("heading", { name: "Your account defaults" })).toBeVisible();
      await expect(p.getByText(/they never change who owns an event/)).toBeVisible();
      await expect(p.getByRole("heading", { name: "Where records come from" })).toBeVisible();
      await expect(p.getByText(/not about who owns the event/)).toBeVisible();
      await expect(p.getByRole("heading", { name: "Who owns what" })).toHaveCount(0);
      await p.close();
    });
  });

  describe("layout", () => {
    for (const w of [320, 390, 1024, 1280]) for (const z of ["100%", "200%"]) {
      it(`${w}px, ${z} text, long unbroken values: no horizontal page scroll, controls reachable`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ meta: { clientRef: "R".repeat(79), locationDetail: "L".repeat(199), notes: "N".repeat(450), labels: ["a"] }, links: true, acctSave: "corrupt" }, { width: w, height: 900 });
        await pick(p, tz(p), /^UTC$/);
        await saveAcct(p).click();
        await expect(attempts(p)).toHaveCount(1);
        await p.evaluate((zz) => { document.documentElement.style.fontSize = zz; }, z);
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await expect(saveMeta(p)).toBeVisible();
        await p.close();
      });
    }
  });

  // ---- Settings UI slice 02: hierarchy, disclosure, descriptions and the clear-draft question (scripted transport, as above) ----
  describe("slice 02: presentation keeps the same behaviour", () => {
    const sources = (p: Page) => p.locator("[data-sources]");
    const clearBtn = (p: Page) => p.getByRole("button", { name: "Clear all fields", exact: true });
    const describedBy = (p: Page, label: string) => p.getByRole("button", { name: new RegExp(`^${label}:`) }).evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" | "));
    async function fresh(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, touch = false) {
      const context = await browser!.newContext({ viewport: size, hasTouch: touch });
      const p = await context.newPage();
      await p.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
      await p.getByLabel("Event name", { exact: true }).waitFor();
      await goTo(p, "Defaults and ownership");
      await p.locator("[data-meta-details][data-load='ready']").waitFor();
      return p;
    }
    it("the record sources are closed until opened, open from the keyboard, are 44px with a coarse pointer, and opening or refreshing writes nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh({ links: true }, { width: 390, height: 844 }, true);
      await expect(sources(p)).not.toHaveAttribute("open", "");
      await expect(p.locator("[data-group='people']")).toBeHidden();
      const summary = sources(p).locator("> summary");
      expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await summary.focus(); await p.keyboard.press("Enter");
      await expect(p.locator("[data-group='people']")).toBeVisible();
      await sources(p).getByRole("button", { name: "Refresh", exact: true }).click();
      expect(await D(p, "puts")).toHaveLength(0); expect(await D(p, "patches")).toHaveLength(0);
      await p.context().close();
    });
    for (const [mode, label] of [["denied403", "No access"], ["denied404", "Not found"]] as const) {
      it(`a refusal (${mode}) while the sources are closed removes the report and its names from the page, and says so beside the title`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await fresh({ links: true });
        await openSources(p);
        await expect(sources(p)).toContainText("Sheet X");
        await D(p, "mode", "ownMode", mode);
        await sources(p).getByRole("button", { name: "Refresh", exact: true }).click();
        await sources(p).locator("> summary").click(); // closed while the refusal is read or just after
        await expect(p.locator("[data-sources-status]")).toHaveText(label);
        await expect(sources(p)).not.toContainText("Sheet X");
        await expect(sources(p).locator("[data-group], a")).toHaveCount(0);
        await p.context().close();
      });
    }
    it("an out-of-date list is announced beside the closed title without showing anything private", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh({ links: true });
      await openSources(p);
      await D(p, "mode", "ownMode", "error");
      await sources(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(p.locator("[data-stale]")).toBeVisible();
      await sources(p).locator("> summary").click();
      await expect(p.locator("[data-sources-status]")).toHaveText("May be out of date");
      expect(await sources(p).locator("> summary").innerText()).not.toContain("Sheet X");
      await p.context().close();
    });
    it("each default's own rule is announced with its control, and an optional field's syntax with its input", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh();
      expect(await describedBy(p, "Default time zone")).toMatch(/no time zone of their own.*Public displays and exports/);
      expect(await describedBy(p, "Default clock format")).toMatch(/Copied into events you create from now on/);
      const colour = p.getByLabel("Brand colour", { exact: true });
      await colour.fill("blue");
      const text = await colour.evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" | "));
      expect(text).toContain("hash sign followed by six"); expect(text).toContain("#1a2b3c"); // the hint, then the field error with its example
      expect(await colour.getAttribute("aria-invalid")).toBe("true");
      await p.context().close();
    });
    it("Clear all fields asks first; keeping the text changes nothing; clearing only empties the form until Save, and Revert brings it back", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh();
      await ref(p).fill("TYPED BUT NOT SAVED");
      await clearBtn(p).focus(); await p.keyboard.press("Enter");
      const q = p.getByRole("alertdialog");
      await expect(q).toContainText("Nothing is saved or deleted yet");
      await q.getByRole("button", { name: "Keep my text", exact: true }).click();
      await expect(q).toHaveCount(0);
      await expect(ref(p)).toHaveValue("TYPED BUT NOT SAVED");
      await expect(clearBtn(p)).toBeFocused();
      await clearBtn(p).click();
      await q.getByRole("button", { name: "Clear fields", exact: true }).click();
      await expect(ref(p)).toHaveValue("");
      await expect(clearBtn(p)).toBeDisabled();
      expect(await D(p, "patches")).toHaveLength(0); // nothing was sent by clearing
      await p.locator("[data-meta-details]").getByRole("button", { name: "Revert changes" }).click();
      await expect(ref(p)).toHaveValue("Stored reference");
      expect(await D(p, "patches")).toHaveLength(0);
      await p.context().close();
    });
    it("two drafts at once: saving the account form keeps the event draft and its risk, and neither Refresh nor a disclosure submits", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh();
      await pick(p, tz(p), /^UTC$/);
      await ref(p).fill("STILL UNSAVED");
      await openSources(p);
      await sources(p).getByRole("button", { name: "Refresh", exact: true }).click();
      expect(await D(p, "puts")).toHaveLength(0); expect(await D(p, "patches")).toHaveLength(0);
      await saveAcct(p).click();
      await expect(aStatus(p)).toHaveText("Saved");
      await expect(ref(p)).toHaveValue("STILL UNSAVED");
      await expect(mStatus(p)).toHaveText("Unsaved changes");
      expect(await D(p, "puts")).toHaveLength(1); expect(await D(p, "patches")).toHaveLength(0);
      await p.context().close();
    });
    it("the clear question does not outlive the form: it closes when the account changes and does not come back", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await fresh();
      await clearBtn(p).click();
      await expect(p.getByRole("alertdialog")).toBeVisible();
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await p.locator("[data-meta-details][data-load='ready']").waitFor();
      await expect(p.getByRole("alertdialog")).toHaveCount(0);
      await p.context().close();
    });
  });
});
