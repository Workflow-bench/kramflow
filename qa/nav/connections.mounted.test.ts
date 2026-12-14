// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__conn, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 60_000 });
// Settings 06: Connections through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (list, create, edit, copy, test and every failure) is scripted in
// qa/nav/connections-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database, and no provider is contacted.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "connections-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const A = "11111111-1111-4111-8111-111111111111";
const K = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__conn[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, settle = true): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[connections pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "Connections");
  if (settle) await p.locator("[data-connections]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const root = (p: Page) => p.locator("[data-connections]").first();
const card = (p: Page, id = A) => p.locator(`[data-connection="${id}"]`);
const ed = (p: Page) => p.locator("[data-editor]");
const nameIn = (p: Page) => ed(p).getByLabel(/^Name/);
const pathIn = (p: Page) => ed(p).getByLabel(/^Path on that source/);
const notices = (p: Page) => p.locator("[data-connections-notices] [data-mutation-attempt]");
const unknown = (p: Page) => p.locator("[data-connections-notices] [data-phase='unknown']");
const dlg = (p: Page) => p.getByRole("alertdialog");
const log = (p: Page) => K(p, "log") as Promise<{ method: string; url: string; body: any }[]>;
const writes = async (p: Page) => (await log(p)).filter((r) => r.method !== "GET");
const addBtn = (p: Page) => p.getByRole("button", { name: "Add connection", exact: true });
// Slice 04–12: Source and Show are the shared Select (button + listbox), not a native <select>; pick() opens it and chooses by visible label ("Rentals (api.rentals.example)" is the option whose value is "rentals", same label text as the native option). Behaviour asserted is unchanged.
const pick = async (trigger: import("playwright-core").Locator, label: string) => { await trigger.click(); await trigger.page().getByRole("option", { name: label, exact: true }).click(); };
async function fillNew(p: Page, label = "Rentals feed") { await addBtn(p).click(); await nameIn(p).fill(label); await pick(ed(p).getByLabel(/^Source/), "Rentals (api.rentals.example)"); await pathIn(p).fill("/v1/jobs"); }

describe("Connections through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[connections mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  describe("KF-068 / KF-042 (moved from the old ui-audit harness)", () => {
    for (const size of [{ width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1200, height: 750 }]) {
      it(`${size.width}x${size.height} at 200% text: no horizontal scroll, with a setup open`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({}, size);
        await fillNew(p, "A".repeat(60));
        await p.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
        await p.waitForTimeout(250);
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        expect(await splitOf(p, ["Rentals"]), "words kept whole").toEqual([]);
        await p.close();
      });
    }
    it("every disabled control that gives a reason points at text that is on the page", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await addBtn(p).click();
      const missing = await root(p).evaluate((el) => [...el.querySelectorAll("button:disabled[aria-describedby]")].filter((b) => !document.getElementById(b.getAttribute("aria-describedby")!)?.textContent?.trim()).length);
      expect(missing).toBe(0);
      await p.close();
    });
  });

  describe("C02 reads: strict, bounded, honest about freshness", () => {
    it("shows the connection with a status word, the source, how it updates and the copy time with zone and age", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(card(p)).toBeVisible();
      await expect(card(p)).toHaveAttribute("data-status", "Up to date");
      await expect(card(p)).toContainText("Source: api.rentals.example");
      await expect(card(p)).toContainText("Manual copy only");
      await expect(card(p).locator("[data-copied]")).toContainText(/\d{4}.*(AM|PM).*(MST|PST|UTC|GMT|MDT|[A-Z]{3,4}).*min ago/);
      await expect(p.locator("[data-read-time]")).toContainText("never starts a copy");
      await expect(p.locator("[data-connections-scope]")).toContainText("do not fill in crew, equipment, readiness or cues");
      await p.close();
    });
    for (const mode of ["error", "malformed", "partial", "no-time", "denied", "unauth", "missing"]) {
      it(`a first read answered '${mode}' shows NO list (never healthy, never empty) and a read-only Try again`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ listMode: mode });
        await expect(root(p)).toHaveAttribute("data-load", "failed");
        await expect(p.getByRole("alert").first()).toBeVisible();
        await expect(p.getByText("PRIVATE SOURCE")).toHaveCount(0);
        await expect(p.getByText("No connections yet")).toHaveCount(0);
        await expect(addBtn(p)).toHaveCount(0);
        const before = (await writes(p)).length;
        await K(p, "mode", "listMode", "ok");
        await p.getByRole("button", { name: "Try again" }).click();
        await expect(card(p)).toBeVisible();
        expect((await writes(p)).length).toBe(before); // a retry is a read, never a copy
        await p.close();
      });
    }
    it("a read that never settles and ignores abort still ends at the deadline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ listMode: "hang" }, undefined, false);
      await expect(p.locator("[data-read-loading]")).toBeVisible();
      await expect(root(p)).toHaveAttribute("data-load", "failed", { timeout: 14_000 });
      await expect(p.getByRole("alert").first()).toContainText("took too long");
      await p.close();
    });
    it("truly empty vs storage unavailable vs no destination vs destination lookup failed are four different messages", async (ctx) => {
      if (SKIP(ctx)) return;
      let p = await open({ empty: true });
      await expect(p.locator("[data-empty]")).toContainText("No connections yet");
      await expect(addBtn(p)).toBeEnabled(); await p.close();
      p = await open({ empty: true, listMode: "off" });
      await expect(p.locator("[data-storage-off]")).toContainText("aren't enabled on this database yet");
      await p.close();
      p = await open({ empty: true, listMode: "no-dest" });
      await expect(p.locator("[data-add-why]")).toContainText("No destination is installed for this event yet");
      await expect(addBtn(p)).toBeDisabled(); await p.close();
      p = await open({ empty: true, listMode: "dest-unavailable" });
      await expect(p.locator("[data-add-why]")).toContainText("couldn't be read");
      await expect(p.locator("[data-add-why]")).not.toContainText("No destination is installed");
      await p.close();
    });
    it("a failed refresh keeps the same context's list with its capture time and an out-of-date label; recovery clears it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await K(p, "mode", "listMode", "error");
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(p.locator("[data-connections-stale]")).toContainText("may be out of date");
      await expect(card(p)).toBeVisible();
      await K(p, "mode", "listMode", "ok");
      await p.locator("[data-connections-stale]").getByRole("button", { name: "Refresh" }).click();
      await expect(p.locator("[data-connections-stale]")).toHaveCount(0);
      await p.close();
    });
    it("an accepted 403 on refresh removes private labels, hosts and notices at once", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "lost" });
      await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click();
      await expect(unknown(p)).toBeVisible();
      await K(p, "mode", "listMode", "denied");
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(root(p)).toHaveAttribute("data-load", "failed");
      await expect(p.getByText("PRIVATE SOURCE")).toHaveCount(0);
      await expect(p.getByText("api.rentals.example")).toHaveCount(0);
      await expect(notices(p)).toHaveCount(0);
      await expect(p.locator("[data-connections-denial]")).toContainText("may still finish");
      await K(p, "mode", "listMode", "ok");
      await p.getByRole("button", { name: "Try again" }).click();
      await expect(card(p)).toBeVisible();
      await expect(unknown(p)).toHaveCount(0); // A -> denied -> authorized A does not resurrect the old notice
      await p.close();
    });
  });

  describe("status words are backed by evidence", () => {
    it("Paused, Ready to sync, Out of date and Needs attention each come from the stored facts", async (ctx) => {
      if (SKIP(ctx)) return;
      let p = await open({ paused: true });
      await expect(card(p)).toHaveAttribute("data-status", "Paused"); await p.close();
      p = await open({ oldCopy: true });
      await expect(card(p)).toHaveAttribute("data-status", "Out of date"); await p.close();
      p = await open({ failing: "The source refused the credentials." });
      await expect(card(p)).toHaveAttribute("data-status", "Needs attention");
      await expect(card(p).locator("[data-health-text]")).toContainText("as of the last success"); await p.close();
      p = await open({ corrupt: true });
      await expect(card(p)).toHaveAttribute("data-status", "Needs attention");
      await expect(card(p).locator("[data-health-text]")).toContainText("left exactly as it is"); await p.close();
    });
    it("enabled is not 'recently synchronised': a paused connection with an old copy shows the copy date, not 'up to date'", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ paused: true, oldCopy: true });
      await expect(card(p)).not.toContainText("Up to date");
      await expect(card(p).locator("[data-copied]")).toContainText("h ago");
      await p.close();
    });
  });

  describe("C01 drafts held above Settings sections and the one leave guard", () => {
    it("a setup being typed survives browsing to another section and back, on desktop and phone", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
        const p = await open({}, size);
        await fillNew(p, "UNSAVED CONNECTION");
        await goTo(p, "Event Details"); await goTo(p, "Connections");
        await expect(nameIn(p)).toHaveValue("UNSAVED CONNECTION");
        await expect(pathIn(p)).toHaveValue("/v1/jobs");
        await p.close();
      }
    });
    it("leaving Settings is guarded while a setup is typed, and not when there is nothing to lose", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const warn = () => p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      expect(await warn()).toBe(false);
      await addBtn(p).click(); expect(await warn()).toBe(false); // opened but nothing typed
      await nameIn(p).fill("x"); expect(await warn()).toBe(true);
      await p.getByRole("button", { name: "Discard changes" }).click();
      expect(await warn()).toBe(false);
      await p.close();
    });
    it("switching account clears the draft; A -> B -> A does not bring it back", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await fillNew(p, "ACCOUNT-A-DRAFT");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(p.getByText("ACCOUNT-A-DRAFT")).toHaveCount(0);
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(card(p)).toBeVisible();
      await expect(ed(p)).toHaveCount(0);
      await p.close();
    });
    it("an unresolved connections request stays visible while another section is open and the other sections keep their own state", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "lost" });
      await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click();
      await expect(unknown(p)).toBeVisible();
      await goTo(p, "Event Details");
      await expect(unknown(p)).toBeVisible();
      await p.getByLabel("Event name", { exact: true }).fill("Edited name");
      await goTo(p, "Connections"); await goTo(p, "Event Details");
      await expect(p.getByLabel("Event name", { exact: true })).toHaveValue("Edited name"); // not touched by the connections tracker
      await p.close();
    });
  });

  describe("C03 strict acknowledgements, stable id, no resend", () => {
    it("a confirmed create: one POST with a stable id, the stored row is listed, a paused note", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await fillNew(p);
      await p.getByRole("button", { name: "Save paused" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("as paused");
      const w = await writes(p); expect(w).toHaveLength(1);
      expect(w[0].body.id).toMatch(/^[0-9a-f-]{36}$/);
      await expect(p.locator("[data-connection]")).toHaveCount(2);
      await expect(ed(p)).toHaveCount(0);
      await p.close();
    });
    for (const mode of ["bare", "wrong-id", "lost"]) {
      it(`a create answered '${mode}' is unknown (no success, no optimistic row), the draft stays and nothing is sent again`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ createMode: mode });
        await fillNew(p);
        await p.getByRole("button", { name: "Save paused" }).click();
        await expect(unknown(p)).toBeVisible();
        await expect(p.getByText("Saved, paused.")).toHaveCount(0);
        await expect(nameIn(p)).toHaveValue("Rentals feed");
        await expect(p.getByRole("button", { name: "Save paused" })).toBeDisabled();
        await p.waitForTimeout(300);
        expect((await writes(p)).length).toBe(1);
        await p.close();
      });
    }
    it("after a lost create answer the original stays tracked, Stop tracking warns, and the deliberate 'Send the same request again' REPLAYS the same id: one connection, never two", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "lost" });
      await fillNew(p);
      await p.getByRole("button", { name: "Save paused" }).click();
      await expect(unknown(p)).toBeVisible();
      await unknown(p).getByRole("button", { name: /Check/ }).first().click();
      await expect(p.locator("[data-connections-notices]")).toContainText("does not show which request stored it");
      await expect(p.locator("[data-connections-notices]")).toContainText("same connection id");
      await K(p, "mode", "createMode", "ok");
      await unknown(p).getByRole("button", { name: "Send the same request again" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("as paused");
      const ids = (await writes(p)).map((w) => w.body.id);
      expect(ids.length).toBe(2);
      expect(new Set(ids).size).toBe(1);
      expect((await K(p, "state") as any[]).filter((c) => c.label === "Rentals feed")).toHaveLength(1);
      await p.close();
    });
    it("a late answer clears only its own draft instance: typing made after pressing Save survives", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "hold" });
      await fillNew(p);
      await p.getByRole("button", { name: "Save paused" }).click();
      await expect.poll(() => K(p, "held")).toBe(1);
      await nameIn(p).fill("Typed while saving");
      await K(p, "release");
      await expect(p.locator("[data-editor-note]")).toContainText("What you typed since is still here");
      await expect(nameIn(p)).toHaveValue("Typed while saving");
      await p.close();
    });
    it("a server refusal beside its field: the message is tied to the control with aria-describedby", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "refuse" });
      await fillNew(p);
      await p.getByRole("button", { name: "Save paused" }).click();
      await p.getByText("Advanced setup").click().catch(() => {});
      await expect(pathIn(p)).toHaveAttribute("aria-invalid", "true");
      expect(await pathIn(p).getAttribute("aria-describedby")).toContain("err-path");
      await expect(p.locator("#err-path")).toContainText("not allowed");
      await p.close();
    });
    it("client-side checks name the field before anything is sent", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await addBtn(p).click();
      await p.getByRole("button", { name: "Save paused" }).click();
      await expect(p.locator("#err-label")).toBeVisible();
      expect((await writes(p)).length).toBe(0);
      await p.close();
    });
  });

  describe("C05 test, enable and the evidence that allows it", () => {
    it("Test connection shows an allowlisted, masked sample, says nothing was saved, and is bound to the exact setup (an edit invalidates it)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await fillNew(p);
      await p.getByRole("button", { name: "Test connection" }).click();
      await expect(p.locator("[data-test-status]")).toContainText("Nothing was saved");
      await expect(p.locator("[data-sample]")).toContainText("name: Summit");
      await expect(p.locator("[data-sample]")).toContainText("api_token: hidden");
      await expect(p.locator("[data-sample]")).not.toContainText("••••");
      expect(await p.locator("[data-sample]").innerText()).not.toContain("SECRET");
      await pathIn(p).fill("/v1/other");
      await expect(p.locator("[data-test-status]")).toContainText("The setup changed since the last test");
      await expect(p.locator("[data-sample]")).toHaveCount(0);
      await p.close();
    });
    it("a dry run that fails shows the reason and no sample; the bare ok answer is not a test", async (ctx) => {
      if (SKIP(ctx)) return;
      let p = await open({ dryMode: "fail" });
      await fillNew(p); await p.getByRole("button", { name: "Test connection" }).click();
      await expect(p.locator("[data-test-status]")).toContainText("refused the credentials"); await p.close();
      p = await open({ dryMode: "bare" });
      await fillNew(p); await p.getByRole("button", { name: "Test connection" }).click();
      await expect(unknown(p)).toBeVisible();
      await expect(p.locator("[data-test-status]")).not.toContainText("Tested:"); await p.close();
    });
    it("Turn on is unavailable until the saved setup is tested; Test saved setup then Turn on works and is revision-checked", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ paused: true });
      await K(p, "external", A, { testedSig: null }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(card(p).getByRole("button", { name: "Turn on" })).toBeDisabled();
      await expect(card(p)).toContainText("Turn on is unavailable until a test of this exact saved setup succeeds");
      await card(p).getByRole("button", { name: "Test saved setup" }).click();
      await expect(card(p).getByRole("button", { name: "Turn on" })).toBeEnabled();
      await card(p).getByRole("button", { name: "Turn on" }).click();
      await expect(card(p)).toHaveAttribute("data-status", /Up to date|Ready to sync/);
      const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ id: A, action: "enable" });
      await p.close();
    });
    it("a toggle answered with a bare ok or a wrong revision is unknown, not 'turned off'", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const mode of ["bare", "wrong-revision"]) {
        const p = await open({ patchMode: mode });
        await card(p).getByRole("button", { name: "Pause" }).click();
        await dlg(p).getByRole("button", { name: "Pause" }).click();
        await expect(unknown(p)).toBeVisible();
        await expect(p.getByText("Paused.", { exact: true })).toHaveCount(0);
        await p.close();
      }
    });
  });

  describe("C04 copy: only a committed copy is a saved copy", () => {
    it("Copy now: a committed complete copy shows the counts and refreshes the copy time", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Copy now" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("Copy saved: 1 new");
      const w = await writes(p); expect(w[0].url).toContain("/sync"); expect(w[0].body).toMatchObject({ fullResync: false, revision: 3 });
      await p.close();
    });
    for (const mode of ["bare", "fetched-only", "lost", "commit-unknown"]) {
      it(`a copy answered '${mode}' is unknown (or an unconfirmed result), never 'synced'`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ syncMode: mode });
        await card(p).getByRole("button", { name: "Copy now" }).click();
        await expect(notices(p).first()).toBeVisible();
        await expect(p.getByText("Copy saved")).toHaveCount(0);
        await p.close();
      });
    }
    it("a copy the server did NOT commit says so and keeps the previous copy; a failed copy is a refusal, not success", async (ctx) => {
      if (SKIP(ctx)) return;
      let p = await open({ syncMode: "not-committed" });
      await card(p).getByRole("button", { name: "Copy now" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("NOT saved");
      await p.close();
      p = await open({ syncMode: "failed" });
      await card(p).getByRole("button", { name: "Copy now" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("refused the credentials");
      await p.close();
    });
    it("Full check asks first and names what it can and cannot do; Copy now needs an enabled connection", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Full check" }).click();
      await expect(dlg(p)).toContainText("Only a COMPLETE scan can mark records");
      await expect(dlg(p)).toContainText("Nothing is deleted");
      await dlg(p).getByRole("button", { name: "Cancel" }).click();
      expect((await writes(p)).length).toBe(0);
      await p.close();
      const q = await open({ paused: true });
      await expect(card(q).getByRole("button", { name: "Copy now" })).toBeDisabled();
      await expect(card(q)).toContainText("Copy is unavailable: it is paused");
      await q.close();
    });
    it("a connection with a running copy is locked and shows Syncing; no second copy can be started", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ syncMode: "hang" });
      await card(p).getByRole("button", { name: "Copy now" }).click();
      await expect(card(p)).toHaveAttribute("data-status", "Syncing");
      await expect(card(p).getByRole("button", { name: "Copy now" })).toBeDisabled();
      await expect(card(p).getByRole("button", { name: "Edit" })).toBeDisabled();
      await expect(card(p).getByRole("button", { name: "Archive" })).toBeDisabled();
      expect((await writes(p)).length).toBe(1);
      await p.close();
    });
  });

  describe("C06 edit, archive, restore, copied records", () => {
    it("Edit opens a frozen baseline; a stale save keeps the draft, shows the stored name, and offers Use stored / Keep my edits; a deliberate second Save applies", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Edit" }).click();
      await nameIn(p).fill("My new name");
      await K(p, "external", A, { label: "Their new name" });
      await p.getByRole("button", { name: "Refresh", exact: true }).click(); // a refresh must not silently rebase the open editor
      await expect(nameIn(p)).toHaveValue("My new name");
      await p.getByRole("button", { name: "Save changes" }).click();
      await expect(p.locator("[data-edit-stale]")).toContainText("Stored now: name “Their new name”");
      await expect(p.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await expect(nameIn(p)).toHaveValue("My new name");
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(p.getByRole("button", { name: "Save changes" })).toBeEnabled();
      expect((await K(p, "state") as any[])[0].label).toBe("Their new name"); // nothing saved by keeping
      await p.getByRole("button", { name: "Save changes" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("Saved “My new name”");
      expect((await K(p, "state") as any[])[0].label).toBe("My new name");
      await p.close();
    });
    it("Use stored values discards the edits only when asked", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Edit" }).click();
      await nameIn(p).fill("Mine");
      await K(p, "external", A, { label: "Theirs" });
      await p.getByRole("button", { name: "Save changes" }).click();
      await p.getByRole("button", { name: "Use stored values (discard my edits)" }).click();
      await expect(nameIn(p)).toHaveValue("Theirs");
      await p.close();
    });
    it("a changed setup pauses the connection and the page says so", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Edit" }).click();
      await pathIn(p).fill("/v2/jobs");
      await expect(ed(p)).toContainText("Changing the setup pauses the connection");
      await p.getByRole("button", { name: "Save changes" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("it is now paused");
      await expect(card(p)).toHaveAttribute("data-status", "Paused");
      await p.close();
    });
    it("Archive names its consequences, keeps the records, lists the entry separately, and Restore returns it paused", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "Archive" }).click();
      await expect(dlg(p)).toContainText("copied records and history are kept");
      await expect(dlg(p)).toContainText("Nothing is sent to, or changed at, the source");
      await expect(dlg(p)).toContainText("its result will not be saved");
      await dlg(p).getByRole("button", { name: "Archive" }).click();
      await expect(p.locator("[data-archived]").first()).toContainText("OLD FEED".length ? "PRIVATE SOURCE" : "");
      await expect(card(p)).toHaveAttribute("data-archived", "");
      await expect(card(p).getByRole("button", { name: "Copy now" })).toHaveCount(0);
      await card(p).getByRole("button", { name: "Restore" }).click();
      await expect(dlg(p)).toContainText("It returns paused");
      await dlg(p).getByRole("button", { name: "Restore" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("Restored “PRIVATE SOURCE” as paused");
      await expect(card(p)).toHaveAttribute("data-status", "Paused");
      expect((await K(p, "state") as any[])[0].records).toBe(3);
      await p.close();
    });
    it("a stale archive refuses with 'nothing was changed' and re-reads", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await K(p, "external", A, { label: "Changed elsewhere" });
      await card(p).getByRole("button", { name: "Archive" }).click();
      await dlg(p).getByRole("button", { name: "Archive" }).click();
      await expect(p.locator("[data-connections-note]")).toContainText("Nothing was changed");
      await expect(card(p)).toBeVisible();
      await p.close();
    });
    it("View copied records: provenance, counts that separate removed/archived/missing, masked fields, filters and skipped explanations", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await card(p).getByRole("button", { name: "View copied records" }).click();
      const r = p.locator("[data-records]");
      await expect(r.locator("[data-provenance]")).toContainText("not live source data");
      await expect(r).toContainText("1 removed at the source");
      await expect(r).toContainText("1 missing in the last full check");
      await expect(r).toContainText("api_token: hidden");
      expect(await r.innerText()).not.toContain("SECRET");
      await expect(r.locator("[data-skipped]")).toContainText("A skipped record is one the source sent without a usable id");
      await pick(r.getByLabel("Show"), "Removed at the source");
      await expect(r.locator("[data-record]")).toHaveCount(1);
      await r.getByRole("button", { name: "Close" }).click();
      await expect(r).toHaveCount(0);
      await p.close();
    });
    it("copied records read failure is shown with a retry, never as 'no records'", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ recordsMode: "error" });
      await card(p).getByRole("button", { name: "View copied records" }).click();
      await expect(p.locator("[data-records]").getByRole("alert")).toContainText("couldn't be read");
      await p.close();
    });
  });

  describe("A -> B -> A and current-generation boundaries", () => {
    const startUnknownCheck = async (p: Page, kind: string) => {
      await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click();
      await expect(unknown(p)).toBeVisible();
      await K(p, "arm", kind);
      await unknown(p).getByRole("button", { name: /Check/ }).first().click();
    };
    const aba = async (p: Page) => {
      await p.evaluate(() => (window as any).__setUser("user-bbbb")); await expect(card(p)).toBeVisible();
      await p.evaluate(() => (window as any).__setUser("user-aaaa")); await expect(card(p)).toBeVisible();
      await addBtn(p).click(); await nameIn(p).fill("NEW-A-DRAFT");
    };
    for (const kind of ["403", "500", "malformed", "200"]) {
      it(`an old Check answered '${kind}' after A -> B -> A cannot cut, clear or alter the fresh workspace`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ createMode: "lost" });
        await startUnknownCheck(p, kind);
        await aba(p);
        await K(p, "releaseArmed");
        await p.waitForTimeout(400);
        await expect(nameIn(p)).toHaveValue("NEW-A-DRAFT");
        await expect(p.locator("[data-connections-denial]")).toHaveCount(0);
        await expect(root(p)).toHaveAttribute("data-load", "ready");
        await p.close();
      });
    }
    it("control: the CURRENT generation's own Check answered 403 cuts the view with the generic warning", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "lost" });
      await startUnknownCheck(p, "403");
      await K(p, "releaseArmed");
      await expect(root(p)).toHaveAttribute("data-load", "failed");
      await expect(p.getByText("PRIVATE SOURCE")).toHaveCount(0);
      await expect(p.locator("[data-connections-denial]")).toContainText("may still finish");
      await p.close();
    });
    it("a late successful copy of an older generation is silent: no toast, no note", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ createMode: "hold" });
      await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click();
      await expect.poll(() => K(p, "held")).toBe(1);
      await p.evaluate(() => (window as any).__setUser("user-bbbb")); await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(card(p)).toBeVisible();
      await K(p, "release");
      await p.waitForTimeout(400);
      await expect(p.getByText("Saved, paused.")).toHaveCount(0);
      await expect(p.locator("[data-connections-note]")).not.toContainText("as paused");
      await p.close();
    });
  });
});
