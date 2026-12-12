// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__rooms, window.__nav, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// Settings 03: Auditoriums through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (the room list, create and rename answers and
// every failure) is scripted in qa/nav/auditoriums-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared, strictApp: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "auditoriums-fixture.ts"));
  ({ browser, skipReason } = prepared);
  strictApp = await prepare("../nav/entry-settings-strict.tsx", path.join(__dirname, "auditoriums-fixture.ts"));
}, 180_000);
afterAll(async () => { await prepared?.close(); await strictApp?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const R = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__rooms[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, ready = true, app: Prepared | null = null): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[auditoriums pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join((app ?? prepared).dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByLabel("Event name", { exact: true }).waitFor();
  await goTo(p, "Auditoriums");
  if (ready) await p.locator("[data-auditoriums][data-load='ready']").waitFor({ timeout: 8000 }).catch(() => {});
  return p;
}
const field = (p: Page) => p.getByLabel("New auditorium", { exact: true });
const add = (p: Page) => p.getByRole("button", { name: "Add", exact: true });
const box = (p: Page) => p.locator("[data-auditoriums]");
const notices = (p: Page) => p.locator("[data-auditorium-notices] [data-mutation-attempt]");
const rowOf = (p: Page, name: string) => box(p).locator("[data-room]").filter({ hasText: name });
const noSend = async (p: Page) => { expect(await R(p, "posts")).toHaveLength(0); expect(await R(p, "renames")).toHaveLength(0); };

describe("Auditoriums through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[auditoriums mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  describe("positive controls", () => {
    it("create: sends the frozen, trimmed name once; the stored room appears; the field clears; read-back shows the same list", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(rowOf(p, "Main Hall")).toBeVisible();
      await field(p).fill("  Studio B  ");
      await add(p).click();
      await expect(p.getByText("Auditorium added", { exact: true })).toBeVisible();
      await expect(rowOf(p, "Studio B")).toBeVisible();
      await expect(field(p)).toHaveValue("");
      const posts = await R(p, "posts");
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({ eventId: "event-1", name: "Studio B" });
      await box(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(box(p).locator("[data-room]")).toHaveCount(2);
      await expect(box(p).locator("[data-stale]")).toHaveCount(0);
      await p.close();
    });
    it("a verified empty list says 'No auditoriums yet' (and only then)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ rooms: [] });
      await expect(p.getByText("No auditoriums yet", { exact: true })).toBeVisible();
      await p.close();
    });
    it("the section describes the truth: rooms are choices on a cue; production fields are shared; no room-specific settings", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(box(p)).toContainText("Choosing a room on a cue shows that cue’s production requirements");
      await expect(box(p)).toContainText("room-specific settings aren’t available yet");
      await expect(box(p)).not.toContainText(/determines which of those fields apply/);
      await p.close();
    });
  });

  describe("reads: explicit, bounded, validated, fenced", () => {
    for (const mode of ["fail", "malformed", "wrong-event", "html"] as const) {
      it(`${mode}: an actionable error, never 'No auditoriums yet'; a read-only retry recovers; nothing was sent`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ roomsRead: mode }, undefined, false);
        await expect(box(p).locator("[data-read-failed]")).toBeVisible({ timeout: 10000 });
        await expect(p.getByText("No auditoriums yet", { exact: true })).toHaveCount(0);
        await expect(box(p)).not.toContainText("Foreign room");
        await R(p, "mode", "roomsRead", "ok");
        await box(p).getByRole("button", { name: "Read the list again" }).click();
        await expect(rowOf(p, "Main Hall")).toBeVisible();
        await noSend(p);
        await p.close();
      });
    }
    it("a read that never answers ends as an error after the deadline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRead: "hang" }, undefined, false);
      await expect(box(p).locator("[data-read-failed]")).toContainText(/took too long/, { timeout: 12000 });
      await p.close();
    });
    for (const [status, mode] of [[401, "denied401"], [403, "denied403"], [404, "denied404"]] as const) {
      it(`${status} on the FIRST read: a refusal state with no names, no retry`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ roomsRead: mode }, undefined, false);
        await expect(box(p).locator("[data-read-failed]")).toBeVisible({ timeout: 10000 });
        await expect(box(p).locator("[data-room]")).toHaveCount(0);
        await expect(box(p).getByRole("button", { name: "Read the list again" })).toHaveCount(0);
        await expect(p.getByText("No auditoriums yet", { exact: true })).toHaveCount(0);
        await p.close();
      });
      it(`${status} on a refresh after a successful read: the room names disappear at once`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open();
        await expect(rowOf(p, "Main Hall")).toBeVisible();
        await R(p, "mode", "roomsRead", mode);
        await box(p).getByRole("button", { name: "Refresh", exact: true }).click();
        await expect(box(p).locator("[data-read-failed]")).toBeVisible();
        await expect(box(p)).not.toContainText("Main Hall");
        await expect(box(p).locator("[data-stale]")).toHaveCount(0);
        await p.close();
      });
    }
    it("a transient failure on a refresh keeps the same context's list, labelled out of date; a fresh validated answer clears the label", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await R(p, "mode", "roomsRead", "fail");
      await box(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(box(p).locator("[data-stale]")).toBeVisible();
      await expect(rowOf(p, "Main Hall")).toBeVisible();
      await R(p, "mode", "roomsRead", "ok");
      await R(p, "add", "Added elsewhere");
      await box(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(rowOf(p, "Added elsewhere")).toBeVisible();
      await expect(box(p).locator("[data-stale]")).toHaveCount(0);
      await p.close();
    });
    it("an older held list for account A cannot restore anything for account B after a switch; no overlapping reads", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await R(p, "mode", "roomsRead", "hold");
      await box(p).getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(box(p).getByRole("button", { name: "Refresh", exact: true })).toBeDisabled();
      await R(p, "mode", "roomsRead", "ok");
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(rowOf(p, "Room of account B")).toBeVisible();
      await R(p, "releaseList");
      await p.waitForTimeout(400);
      await expect(box(p)).not.toContainText("Main Hall");
      await expect(rowOf(p, "Room of account B")).toBeVisible();
      await p.close();
    });
  });

  describe("create: strict confirmation, unknown outcomes, no resend", () => {
    for (const mode of ["corrupt", "ok-only", "no-id", "wrong-event", "wrong-name", "server500", "lost"] as const) {
      it(`${mode}: never 'added'; the name is kept; an unresolved notice stays on EVERY section; nothing is resent; Add stays blocked`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ roomsSave: mode });
        await field(p).fill("Main Hall 2");
        await add(p).click();
        await expect(notices(p)).toHaveCount(1);
        await expect(p.locator("[data-auditorium-notices] [data-phase='unknown']")).toBeVisible();
        await expect(p.getByText("Auditorium added", { exact: true })).toHaveCount(0);
        await expect(field(p)).toHaveValue("Main Hall 2");
        await expect(add(p)).toBeDisabled();
        await goTo(p, "Event Details");
        await expect(notices(p)).toHaveCount(1);
        await p.waitForTimeout(300);
        expect(await R(p, "posts")).toHaveLength(1);
        await p.close();
      });
    }
    it("the unknown notice offers a read-only observation and a warned Stop tracking, and NEVER a resend", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "lost" });
      await field(p).fill("Studio C");
      await add(p).click();
      await expect(p.getByRole("button", { name: "Send the same request again" })).toHaveCount(0);
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await expect(notices(p)).toContainText("does not show which request created it");
      await expect(notices(p)).toContainText("1 named “Studio C”");
      expect(await notices(p).innerText()).not.toMatch(/safe to retry|has not been created|nothing was created/i);
      await expect(notices(p)).toContainText("you may end up with two");
      expect(await R(p, "posts")).toHaveLength(1);
      await p.close();
    });
    it("a refusal keeps the typed text and names the field", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "refuse" });
      await field(p).fill("Typed name");
      await add(p).click();
      await expect(p.getByText("Keep the name to 120 characters or fewer.").first()).toBeVisible();
      await expect(field(p)).toHaveValue("Typed name");
      await expect(notices(p)).toHaveCount(0);
      await p.close();
    });
    it("rapid submit: a double click and Enter plus a click in the same turn send ONE request", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "hold" });
      await field(p).fill("Once");
      await add(p).dblclick();
      await field(p).press("Enter");
      await p.waitForTimeout(250);
      expect(await R(p, "posts")).toHaveLength(1);
      await R(p, "finish");
      await expect(rowOf(p, "Once")).toBeVisible();
      await p.close();
    });
    it("a late success clears only the exact draft that was sent: newer typing survives", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "hold" });
      await field(p).fill("Sent room");
      await add(p).click();
      await field(p).fill("NEWER STUDIO DRAFT");
      await R(p, "finish");
      await expect(rowOf(p, "Sent room")).toBeVisible();
      await expect(field(p)).toHaveValue("NEWER STUDIO DRAFT");
      await p.close();
      const q = await open({ roomsSave: "hold" });
      await field(q).fill("Same text");
      await add(q).click();
      await R(q, "finish");
      await expect(field(q)).toHaveValue(""); // unchanged since it was sent: cleared
      await q.close();
    });
    it("a send still in flight for account A answers into nothing under account B (no list change, no toast, no block)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "hold" });
      await field(p).fill("A PRIVATE ROOM");
      await add(p).click();
      await R(p, "mode", "roomsSave", "ok");
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(rowOf(p, "Room of account B")).toBeVisible();
      await expect(p.locator("body")).not.toContainText("A PRIVATE ROOM");
      await field(p).fill("B typing");
      await R(p, "finish");
      await p.waitForTimeout(400);
      await expect(p.getByText("Auditorium added", { exact: true })).toHaveCount(0);
      await expect(p.locator("body")).not.toContainText("A PRIVATE ROOM");
      await expect(field(p)).toHaveValue("B typing");
      await expect(add(p)).toBeEnabled();
      await p.close();
    });
    it("A -> B -> A: an unknown create of A is not shown for B, B can add, and A returns to a clean slate; sign-out clears", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "lost" });
      await field(p).fill("Lost A room");
      await add(p).click();
      await expect(notices(p)).toHaveCount(1);
      await R(p, "mode", "roomsSave", "ok");
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(notices(p)).toHaveCount(0);
      await expect(field(p)).toHaveValue("");
      await field(p).fill("B room");
      await expect(add(p)).toBeEnabled();
      await R(p, "as", "user-aaaa");
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(notices(p)).toHaveCount(0);
      await expect(field(p)).toHaveValue("");
      await p.evaluate(() => (window as any).__setUser(null));
      await expect(notices(p)).toHaveCount(0);
      await p.close();
    });
  });

  describe("names", () => {
    it("121 characters is refused beside the field with a count, Add disabled, the text kept; 120 is accepted; an emoji counts once", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await field(p).fill("x".repeat(121));
      await expect(add(p)).toBeDisabled();
      await expect(field(p)).toHaveAttribute("aria-invalid", "true");
      await expect(box(p)).toContainText("Keep the name to 120 characters or fewer.");
      await expect(field(p)).toHaveValue("x".repeat(121));
      await field(p).fill("😀".repeat(120));
      await expect(add(p)).toBeEnabled();
      await field(p).fill("   ");
      await expect(add(p)).toBeDisabled();
      await noSend(p);
      await p.close();
    });
    it("a duplicate name shows a visible warning that guides reuse, and does not block or merge anything", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await field(p).fill("  main   HALL ");
      await expect(p.locator("[data-duplicate]")).toContainText("Choose that one on the cue instead");
      await expect(add(p)).toBeEnabled();
      await field(p).fill("Main Hall West");
      await expect(p.locator("[data-duplicate]")).toHaveCount(0);
      await p.close();
    });
    it("an existing very long name renders safely and is not modified", async (ctx) => {
      if (SKIP(ctx)) return;
      const long = "L".repeat(500);
      const p = await open({ rooms: [{ name: long }] });
      await expect(rowOf(p, long)).toBeVisible();
      expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await noSend(p);
      await p.close();
    });
  });

  describe("rename: stable id, version baseline, conflicts", () => {
    it("renames one room: the id stays, the label updates, one PATCH with the baseline version", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const idBefore = await rowOf(p, "Main Hall").getAttribute("data-room");
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("  Main Hall (East)  ");
      await p.getByRole("button", { name: "Save name" }).click();
      await expect(p.getByText("Auditorium renamed", { exact: true })).toBeVisible();
      await expect(rowOf(p, "Main Hall (East)")).toHaveAttribute("data-room", idBefore!);
      const r = await R(p, "renames");
      expect(r).toHaveLength(1);
      expect(r[0].body).toEqual({ eventId: "event-1", name: "Main Hall (East)", expected_version: 1 });
      expect(r[0].id).toBe(idBefore);
      await p.close();
    });
    it("a stale rename is a conflict showing both names; the person's text is kept; keep my edit takes mine, use stored takes the stored name; nothing automatic", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("My name");
      await R(p, "setRoom", "Main Hall", { name: "Their name", version: 2 });
      await p.getByRole("button", { name: "Save name" }).click();
      const c = box(p).locator("[data-conflict]");
      await expect(c).toContainText("My name");
      await expect(c).toContainText("Their name");
      expect(await R(p, "renames")).toHaveLength(1);
      await c.getByRole("button", { name: "Keep my edit and review" }).click();
      await expect(p.getByLabel(/New name for/)).toHaveValue("My name");
      expect(await R(p, "renames")).toHaveLength(1);
      await p.getByRole("button", { name: "Save name" }).click();
      await expect(rowOf(p, "My name")).toBeVisible();
      await p.close();
      const q = await open();
      await q.getByRole("button", { name: "Rename Main Hall" }).click();
      await q.getByLabel("New name for Main Hall").fill("Mine");
      await R(q, "setRoom", "Main Hall", { name: "Theirs", version: 2 });
      await q.getByRole("button", { name: "Save name" }).click();
      await box(q).locator("[data-conflict]").getByRole("button", { name: "Use the stored name" }).click();
      await expect(rowOf(q, "Theirs")).toBeVisible();
      await q.close();
    });
    it("a conflict that arrives after newer typing keeps the CURRENT text", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRename: "hold409" });
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("Sent text");
      await p.getByRole("button", { name: "Save name" }).click();
      await p.getByLabel("New name for Main Hall").fill("Newer text");
      await R(p, "setRoom", "Main Hall", { name: "Their name", version: 2 });
      await R(p, "release409");
      await box(p).locator("[data-conflict]").getByRole("button", { name: "Keep my edit and review" }).click();
      await expect(p.getByLabel(/New name for/)).toHaveValue("Newer text");
      await p.close();
    });
    for (const mode of ["corrupt", "partial", "server500", "lost"] as const) {
      it(`rename ${mode}: unknown, never 'renamed', the text kept, a page-level notice, nothing resent`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ roomsRename: mode });
        await p.getByRole("button", { name: "Rename Main Hall" }).click();
        await p.getByLabel("New name for Main Hall").fill("Renamed?");
        await p.getByRole("button", { name: "Save name" }).click();
        await expect(p.locator("[data-auditorium-notices] [data-phase='unknown']")).toBeVisible();
        await expect(p.getByText("Auditorium renamed", { exact: true })).toHaveCount(0);
        await expect(p.getByLabel("New name for Main Hall")).toHaveValue("Renamed?");
        await goTo(p, "Navigation");
        await expect(notices(p)).toHaveCount(1);
        await p.waitForTimeout(300);
        expect(await R(p, "renames")).toHaveLength(1);
        await p.close();
      });
    }
    it("a database without the version column: Rename is not offered and the page says why", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ noVersion: true });
      await expect(rowOf(p, "Main Hall")).toBeVisible();
      await expect(p.getByRole("button", { name: /^Rename/ })).toHaveCount(0);
      await expect(box(p)).toContainText("Renaming isn’t enabled on this database yet.");
      await p.close();
    });
    it("R1: Refresh does not rebase an open edit: Save is still sent against the opening baseline and the real 409 shows; nothing is resent", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("MY OLDER DRAFT");
      await R(p, "setRoom", "Main Hall", { name: "OTHER OWNER NAME", version: 2 });
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      const t = p.getByRole("textbox", { name: "New name for OTHER OWNER NAME" });
      await expect(t).toHaveValue("MY OLDER DRAFT");
      await expect(box(p).locator("[data-edit-drift]")).toContainText("Main Hall");
      expect(await R(p, "renames")).toHaveLength(0);
      await p.getByRole("button", { name: "Save name" }).click();
      await expect(box(p).locator("[data-conflict]")).toContainText("OTHER OWNER NAME");
      const r = await R(p, "renames");
      expect(r).toHaveLength(1);
      expect(r[0].body.expected_version).toBe(1);
      await p.waitForTimeout(300);
      expect(await R(p, "renames")).toHaveLength(1);
      expect((await R(p, "rooms")).find((x: any) => x.id === r[0].id).name).toBe("OTHER OWNER NAME");
      await p.close();
    });
    it("R2: a late conflict for room A stays on A and does not touch B's newer draft; B stays usable", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRename: "hold409" });
      await R(p, "add", "Studio B");
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("SENT A");
      await p.getByRole("button", { name: "Save name" }).click();
      await p.getByRole("button", { name: "Rename Studio B" }).click();
      await p.getByLabel("New name for Studio B").fill("NEWER B DRAFT");
      await R(p, "setRoom", "Main Hall", { name: "THEIRS", version: 2 });
      await R(p, "release409");
      const c = box(p).locator("[data-conflict]");
      await expect(c).toHaveCount(1);
      await expect(c).toContainText("Main Hall");
      await expect(c.locator("xpath=ancestor::li")).toContainText("SENT A");
      await c.getByRole("button", { name: "Keep my edit and review" }).click();
      await expect(p.getByLabel("New name for Studio B")).toHaveValue("NEWER B DRAFT");
      await expect(p.getByLabel("New name for Studio B")).toBeEnabled();
      await R(p, "mode", "roomsRename", undefined);
      await p.getByLabel("New name for Studio B").locator("xpath=ancestor::form").getByRole("button", { name: "Save name" }).click();
      await expect(rowOf(p, "NEWER B DRAFT")).toBeVisible();
      await p.close();
    });
    it("R2: the same room reopened gets a new editor; the old conflict is stated on the page and does not hijack it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRename: "hold409" });
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("OLD EDIT");
      await p.getByRole("button", { name: "Save name" }).click();
      await p.getByRole("button", { name: "Cancel" }).click();
      await R(p, "setRoom", "Main Hall", { name: "THEIRS", version: 2 });
      await p.getByRole("button", { name: "Rename Main Hall" }).click().catch(() => {});
      await R(p, "release409");
      await expect(box(p).locator("[data-notice], [data-edit]").first()).toBeVisible();
      await expect(box(p).locator("[data-conflict]")).toHaveCount(0);
      await expect(box(p)).toContainText("was refused");
      await p.close();
    });
    it("R2: a success for an older revision closes nothing when newer text was typed; a closed editor is not reopened", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRename: "hold" });
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("FIRST");
      await p.getByRole("button", { name: "Save name" }).click();
      await p.getByLabel(/New name for/).fill("FIRST PLUS MORE");
      await R(p, "finishRename");
      await expect(rowOf(p, "FIRST")).toBeVisible();
      await expect(p.getByLabel(/New name for/)).toHaveValue("FIRST PLUS MORE");
      await p.close();
      const q = await open({ roomsRename: "hold" });
      await q.getByRole("button", { name: "Rename Main Hall" }).click();
      await q.getByLabel("New name for Main Hall").fill("CLOSED");
      await q.getByRole("button", { name: "Save name" }).click();
      await q.getByRole("button", { name: "Cancel" }).click();
      await R(q, "finishRename");
      await expect(rowOf(q, "CLOSED")).toBeVisible();
      await expect(q.getByLabel(/New name for/)).toHaveCount(0);
      await q.close();
    });
    it("rename and a rapid double press send one request", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsRename: "hold" });
      await p.getByRole("button", { name: "Rename Main Hall" }).click();
      await p.getByLabel("New name for Main Hall").fill("Once only");
      await p.getByRole("button", { name: "Save name" }).dblclick();
      await p.waitForTimeout(250);
      expect(await R(p, "renames")).toHaveLength(1);
      await R(p, "finishRename");
      await expect(rowOf(p, "Once only")).toBeVisible();
      await p.close();
    });
  });

  describe("who may write, and drafts", () => {
    it("a viewer sees the rooms and the reason, with no Add form and no Rename; nothing is sent", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ role: "viewer" });
      await expect(rowOf(p, "Main Hall")).toBeVisible();
      await expect(field(p)).toHaveCount(0);
      await expect(p.getByRole("button", { name: /^Rename/ })).toHaveCount(0);
      await expect(box(p)).toContainText("Only an editor or the event owner can change this.");
      await noSend(p);
      await p.close();
    });
    it("a typed name survives Auditoriums -> another section -> Auditoriums, and an unsaved name asks before a link leaves", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await field(p).fill("UNSAVED BLACK BOX");
      await goTo(p, "Event Details"); await goTo(p, "Navigation"); await goTo(p, "Auditoriums");
      await expect(field(p)).toHaveValue("UNSAVED BLACK BOX");
      await p.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<a id="probe-link" href="/e/event-1/operator">Console</a>'));
      expect(await p.evaluate(() => JSON.stringify(history.state))).toContain("kfCueEditor");
      await p.locator("#probe-link").click();
      await expect(p.getByRole("alertdialog")).toContainText("Nothing has been sent");
      await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
      await expect(field(p)).toHaveValue("UNSAVED BLACK BOX");
      await p.close();
    });
    it("an unknown create makes leaving say discarding does not cancel it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roomsSave: "lost" });
      await field(p).fill("In doubt");
      await add(p).click();
      await expect(notices(p)).toHaveCount(1);
      await p.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<a id="probe-link" href="/e/event-1/operator">Console</a>'));
      await p.locator("#probe-link").click();
      await expect(p.getByRole("alertdialog")).toContainText("Leaving does not cancel or undo it");
      await p.close();
    });
  });

  describe("React Strict Mode", () => {
    it("reads, a draft, a create and an account switch behave the same under Strict Mode, with no page errors and one request", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(`file://${path.join(strictApp.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa" }))}`);
      await p.getByLabel("Event name", { exact: true }).waitFor();
      await goTo(p, "Auditoriums");
      await p.locator("[data-auditoriums][data-load='ready']").waitFor({ timeout: 8000 });
      await field(p).fill("Strict room");
      await goTo(p, "Navigation"); await goTo(p, "Auditoriums");
      await expect(field(p)).toHaveValue("Strict room");
      await add(p).click();
      await expect(rowOf(p, "Strict room")).toBeVisible();
      expect(await R(p, "posts")).toHaveLength(1);
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(rowOf(p, "Room of account B")).toBeVisible();
      await expect(p.locator("body")).not.toContainText("Strict room");
      expect(errors).toEqual([]);
      await p.close();
    });
  });

  // Layout (320 to 1280 px, 200% text, long unbroken names) is NOT asserted here: this harness mounts the page without the app's stylesheet, so wrapping and overflow rules do not apply.
  // It is checked in real Chrome against the real stylesheet in integration/run-ui.mjs.
});

// Delete, usage and Restore (Settings 03 completion). Same rules as above: the confirmation names the exact room, usage is read before and re-checked by the database, an unknown outcome is never resent,
// and another room's open editor is never touched. Controlled fixture (a model of the routes), not the database: the real routes and the real race are in the integration scripts.
describe("Auditorium delete, usage and restore through the real Settings page", () => {
  const rooms = (extra: Record<string, unknown>[] = []) => [{ name: "Main Hall", uses: 2, cues: [{ id: "c1", name: "Opening keynote", session_id: "s1", show_label: "Day 1 · Opening" }, { id: "c2", name: "Closing", session_id: "s2", show_label: "Day 2" }] }, { name: "Studio B", uses: 0 }, ...extra];
  const delBtn = (p: Page, name: string) => p.getByRole("button", { name: `Delete ${name}`, exact: true });
  const confirm = (p: Page, name: string) => p.getByRole("button", { name: `Delete “${name}”`, exact: true });
  const dialog = (p: Page) => p.locator("[data-delete-dialog]");

  it("an unused room: the dialog names the exact room, then it moves to Deleted auditoriums with an Undo that restores the SAME room", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms() });
    const idBefore = await rowOf(p, "Studio B").getAttribute("data-room");
    await expect(rowOf(p, "Studio B").locator("[data-usage]")).toHaveText("Not used");
    await expect(rowOf(p, "Main Hall").locator("[data-usage]")).toHaveText("Used by 2 cues");
    await delBtn(p, "Studio B").click();
    await expect(p.getByText("Delete “Studio B”?", { exact: true })).toBeVisible();
    await expect(dialog(p)).toContainText("No cue uses this room.");
    expect(await R(p, "deletes")).toHaveLength(0);
    await confirm(p, "Studio B").click();
    await expect(rowOf(p, "Studio B")).toHaveCount(0);
    await expect(p.locator("[data-undo]")).toContainText("Deleted “Studio B”");
    const sent = await R(p, "deletes");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: idBefore, body: { eventId: "event-1", expected_version: 1 } });
    await p.locator("[data-deleted-rooms] summary").click();
    await expect(p.locator("[data-deleted-room]")).toHaveCount(1);
    await p.locator("[data-undo]").getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rowOf(p, "Studio B")).toBeVisible();
    expect(await rowOf(p, "Studio B").getAttribute("data-room")).toBe(idBefore);
    await expect(p.locator("[data-deleted-room]")).toHaveCount(0);
    expect((await R(p, "restores"))[0]).toMatchObject({ id: idBefore, body: { expected_version: 2, allow_duplicate: false } });
    await p.close();
  });

  it("a room that is in use cannot be confirmed: the dialog explains, lists the cues with a route to them, and nothing is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms() });
    await delBtn(p, "Main Hall").click();
    await expect(dialog(p).locator("[data-blocked]")).toContainText("used by 2 cues");
    await expect(dialog(p).locator("[data-blocked]")).toContainText("Nothing is cleared for you");
    await expect(dialog(p).getByRole("link", { name: "Opening keynote" })).toHaveAttribute("href", "/e/event-1/operator/cue-sheet?session=s1");
    await expect(confirm(p, "Main Hall")).toBeDisabled();
    expect(await R(p, "deletes")).toHaveLength(0);
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(rowOf(p, "Main Hall")).toBeVisible();
    await p.close();
  });

  it("the database refuses a room that gained a cue after the preview: the dialog turns into the blocked explanation, the room stays, and nothing is retried", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms(), roomsDelete: "inuse" });
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(dialog(p)).toContainText(/can.t be deleted|was not deleted/);
    await expect(rowOf(p, "Studio B")).toBeVisible();
    expect(await R(p, "deletes")).toHaveLength(1);
    await expect(p.locator("[data-undo]")).toHaveCount(0);
    await p.close();
  });

  it("a lost reply to a delete is unresolved: no resend, the room's actions stay off, and only a read-only check is offered", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms(), roomsDelete: "lost" });
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(notices(p)).toHaveCount(1);
    await expect(delBtn(p, "Studio B")).toBeDisabled();
    await p.waitForTimeout(600);
    expect(await R(p, "deletes")).toHaveLength(1);
    await p.close();
  });

  it("Delete never touches another room's open rename draft, and a room being renamed cannot be deleted from under its draft", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms() });
    await p.getByRole("button", { name: "Rename Main Hall", exact: true }).click();
    await p.getByLabel("New name for Main Hall", { exact: true }).fill("Draft hall name");
    await expect(delBtn(p, "Main Hall")).toHaveCount(0); // its row is an editor now, there is no Delete beside a draft
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(rowOf(p, "Studio B")).toHaveCount(0);
    await expect(p.getByLabel("New name for Main Hall", { exact: true })).toHaveValue("Draft hall name");
    await p.close();
  });

  it("restoring onto a name an active room already has asks first, and keeps the same room when the person says so", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms() });
    const idB = await rowOf(p, "Studio B").getAttribute("data-room");
    await delBtn(p, "Studio B").click(); await confirm(p, "Studio B").click();
    await expect(rowOf(p, "Studio B")).toHaveCount(0);
    await field(p).fill("studio  b"); await add(p).click();
    await expect(rowOf(p, "studio b")).toBeVisible();
    await p.locator("[data-deleted-rooms] summary").click();
    await p.getByRole("button", { name: "Restore Studio B", exact: true }).click();
    await expect(p.locator("[data-restore-ask]")).toContainText("Another active room is already called");
    expect(await R(p, "restores")).toHaveLength(1); // the first attempt only; nothing restored yet
    await expect(p.locator("[data-deleted-room]")).toHaveCount(1);
    await p.locator("[data-restore-ask]").getByRole("button", { name: "Restore anyway", exact: true }).click();
    await expect(p.locator("[data-deleted-room]")).toHaveCount(0);
    expect((await R(p, "restores"))[1].body.allow_duplicate).toBe(true);
    expect(await box(p).locator(`[data-room="${idB}"]`).count()).toBe(1);
    await p.close();
  });

  it("an unreadable usage preview says so and does not block (the database still decides)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: rooms(), usageRead: "fail" });
    await delBtn(p, "Studio B").click();
    await expect(dialog(p)).toContainText("Couldn’t read which cues use this room");
    await expect(confirm(p, "Studio B")).toBeEnabled();
    await p.close();
  });

  it("without the delete lifecycle (a database that has not been enabled) no Delete and no Deleted view is offered", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ rooms: rooms() });
    await expect(rowOf(p, "Studio B")).toBeVisible();
    await expect(box(p).getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    await expect(p.locator("[data-deleted-rooms]")).toHaveCount(0);
    await expect(p.getByRole("button", { name: "Rename Studio B", exact: true })).toBeVisible();
    await p.close();
  });

  it("a viewer sees usage but no Delete, Restore or Undo", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ role: "viewer", lifecycle: true, rooms: rooms() });
    await expect(rowOf(p, "Main Hall").locator("[data-usage]")).toHaveText("Used by 2 cues");
    await expect(box(p).getByRole("button", { name: /^Delete|^Rename|^Restore/ })).toHaveCount(0);
    await p.close();
  });
});

// R1 corrections (Codex retest): an unknown Delete must never trap the person in its confirmation, and a Delete or Restore is only a success when the answer STATES the new deletion state.
// Same controlled fixture as above (a model of the routes), not the database: the real-stack control is in integration/r1-*.
describe("R1: unknown Delete recovery and strict lifecycle acknowledgements", () => {
  const two = [{ name: "Studio B", uses: 0 }, { name: "Studio C", uses: 0 }, { name: "Main Hall", uses: 0 }];
  const delBtn = (p: Page, name: string) => p.getByRole("button", { name: `Delete ${name}`, exact: true });
  const confirm = (p: Page, name: string) => p.getByRole("button", { name: `Delete “${name}”`, exact: true });
  const dlg = (p: Page) => p.getByRole("alertdialog");
  const toastCount = (p: Page, t: string) => p.getByText(t, { exact: true }).count();

  it("sending is bounded and still locked; after the real 15 s deadline the dialog is unknown, Close is enabled, Escape closes it, and the notice with Check and Stop tracking is reachable", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: two, roomsDelete: "hold" });
    await delBtn(p, "Studio B").click();
    await expect(dlg(p)).toContainText("No cue uses this room.");
    await confirm(p, "Studio B").click();
    await expect(dlg(p).getByRole("button", { name: "Cancel", exact: true })).toBeDisabled(); // sending: locked, for a bounded time only
    await expect(dlg(p).locator("[data-delete-unknown]")).toHaveCount(0);
    await expect(dlg(p).locator("[data-delete-unknown]")).toBeVisible({ timeout: 20000 }); // the deadline passed: unknown
    const close = dlg(p).getByRole("button", { name: "Close", exact: true });
    await expect(close).toBeEnabled();
    await expect(confirm(p, "Studio B")).toBeDisabled(); // the same Delete cannot be sent again from here
    await p.keyboard.press("Escape"); // Escape follows the same close policy
    await expect(dlg(p)).toHaveCount(0);
    await expect(notices(p)).toHaveCount(1);
    await expect(p.locator("[data-auditorium-notices] [data-phase='unknown']")).toBeVisible();
    await expect(notices(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible();
    await expect(notices(p).getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
    await expect(delBtn(p, "Studio B")).toBeDisabled(); // the room stays protected against a repeat Delete
    await goTo(p, "Event Details");
    await expect(notices(p)).toHaveCount(1); // the notice survives a section switch
    await goTo(p, "Auditoriums");
    await expect(delBtn(p, "Studio B")).toBeDisabled();
    expect(await R(p, "deletes")).toHaveLength(1); // one POST only
    // The late success after the dialog was closed: the room moves, the toast is shown, no dialog comes back.
    await R(p, "finishDelete");
    await expect(rowOf(p, "Studio B")).toHaveCount(0);
    await expect(p.locator("[data-undo]")).toContainText("Deleted “Studio B”");
    await expect(dlg(p)).toHaveCount(0);
    expect(await R(p, "deletes")).toHaveLength(1);
    await p.close();
  });

  it("an unknown delete: Close by keyboard returns focus to the page, by backdrop works too, and Close never cancels, settles or resends", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: two, roomsDelete: "lost" });
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(dlg(p).locator("[data-delete-unknown]")).toBeVisible();
    // keyboard: Tab stays inside the modal and reaches Close
    for (let i = 0; i < 4; i++) { await p.keyboard.press("Tab"); expect(await p.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]"))).toBe(true); }
    await dlg(p).getByRole("button", { name: "Close", exact: true }).focus();
    await p.keyboard.press("Enter");
    await expect(dlg(p)).toHaveCount(0);
    expect(await p.evaluate(() => document.activeElement === document.body || !document.activeElement?.closest("[role=alertdialog]"))).toBe(true);
    await expect(notices(p)).toHaveCount(1);
    await delBtn(p, "Studio C").click(); // another room's confirmation is still available
    await dlg(p).click({ position: { x: 1, y: 1 }, force: true }); // inside the dialog: stays open
    await expect(dlg(p)).toBeVisible();
    await p.mouse.click(5, 5); // backdrop
    await expect(dlg(p)).toHaveCount(0);
    await p.waitForTimeout(400);
    expect(await R(p, "deletes")).toHaveLength(1);
    expect(await toastCount(p, "Auditorium deleted")).toBe(0);
    await p.close();
  });

  it("A unknown, closed, B opened: A's LATE refusal does not close B's newer confirmation, and the page says what happened to A", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: two, roomsDelete: "hold-conflict" });
    await p.getByRole("button", { name: "Rename Main Hall", exact: true }).click();
    await p.getByLabel("New name for Main Hall", { exact: true }).fill("Draft hall name");
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(dlg(p).locator("[data-delete-unknown]")).toBeVisible({ timeout: 20000 });
    await p.keyboard.press("Escape");
    await expect(dlg(p)).toHaveCount(0);
    await delBtn(p, "Studio C").click(); // B: a newer confirmation
    await expect(dlg(p)).toContainText("Delete “Studio C”?");
    await expect(dlg(p)).toContainText("No cue uses this room.");
    await R(p, "finishDelConflict"); // A's 409 arrives now
    await expect(box(p)).toContainText("changed somewhere else after you opened it");
    await expect(dlg(p)).toBeVisible();
    await expect(dlg(p)).toContainText("Delete “Studio C”?");
    await expect(confirm(p, "Studio C")).toBeEnabled();
    await expect(p.getByLabel("New name for Main Hall", { exact: true })).toHaveValue("Draft hall name"); // another room's typed draft is untouched
    await expect(notices(p)).toHaveCount(0); // A's refusal ended its tracked attempt
    await expect(delBtn(p, "Studio B")).toBeDisabled(); // B's dialog is open, so no second one opens
    expect(await R(p, "deletes")).toHaveLength(1);
    await p.close();
  });

  it("the SAME dialog still closes on its own conflict, and a late refusal with no dialog open only leaves the page notice", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: two, roomsDelete: "hold-conflict" });
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(dlg(p).locator("[data-delete-unknown]")).toBeVisible({ timeout: 20000 });
    await R(p, "finishDelConflict"); // answered while its own dialog is still open: that dialog closes
    await expect(dlg(p)).toHaveCount(0);
    await expect(box(p)).toContainText("changed somewhere else after you opened it");
    await expect(rowOf(p, "Studio B")).toBeVisible();
    await p.close();
  });

  for (const mode of ["ack-missing", "ack-wrongtype", "ack-badstamp", "ack-contradict"] as const) {
    it(`Delete ${mode}: not 'deleted', the room is not moved, no Undo, the attempt is unresolved and nothing is resent`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ lifecycle: true, rooms: two, roomsDelete: mode });
      await delBtn(p, "Studio B").click();
      await confirm(p, "Studio B").click();
      await expect(p.locator("[data-auditorium-notices] [data-phase='unknown']")).toBeVisible();
      expect(await toastCount(p, "Auditorium deleted")).toBe(0);
      await expect(rowOf(p, "Studio B")).toBeVisible();
      await expect(p.locator("[data-undo]")).toHaveCount(0);
      await expect(p.locator("[data-deleted-room]")).toHaveCount(0);
      await p.waitForTimeout(300);
      expect(await R(p, "deletes")).toHaveLength(1);
      await p.close();
    });
    it(`Restore ${mode}: not 'restored', the room stays under Deleted, not in the active list, the attempt is unresolved and nothing is resent`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ lifecycle: true, rooms: [{ name: "Main Hall" }, { name: "Old Annex", deleted_at: "2026-11-11T10:00:00Z", version: 2 }], roomsRestore: mode });
      await p.getByText("Deleted auditoriums (1)", { exact: true }).click();
      await p.getByRole("button", { name: "Restore Old Annex", exact: true }).click();
      await expect(p.locator("[data-auditorium-notices] [data-phase='unknown']")).toBeVisible();
      expect(await toastCount(p, "Auditorium restored")).toBe(0);
      await expect(p.locator("[data-deleted-room]")).toHaveCount(1);
      await expect(rowOf(p, "Old Annex")).toHaveCount(0);
      await p.waitForTimeout(300);
      expect(await R(p, "restores")).toHaveLength(1);
      await p.close();
    });
  }

  it("positive controls: explicit null on Restore and a valid timestamp on Delete are successes, and a first-attempt refusal is still a refusal, not an unknown", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ lifecycle: true, rooms: [{ name: "Studio B", uses: 0 }, { name: "Old Annex", deleted_at: "2026-11-11T10:00:00Z", version: 2 }] });
    await delBtn(p, "Studio B").click();
    await confirm(p, "Studio B").click();
    await expect(p.locator("[data-undo]")).toContainText("Deleted “Studio B”");
    await p.locator("[data-deleted-rooms] summary").click();
    await p.getByRole("button", { name: "Restore Old Annex", exact: true }).click();
    await expect(rowOf(p, "Old Annex")).toBeVisible();
    await expect(notices(p)).toHaveCount(0);
    await p.close();
    const q = await open({ lifecycle: true, rooms: two, roomsDelete: "inuse" });
    await delBtn(q, "Studio B").click();
    await confirm(q, "Studio B").click();
    await expect(dlg(q)).toContainText(/was not deleted|can.t be deleted/);
    await expect(notices(q)).toHaveCount(0); // a definite refusal is not an unknown outcome
    await q.close();
  });
});
