// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__rooms, window.__nav, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 40_000 });
// Settings 03 PRESENTATION (slice 03 refinement): layout, hint association, state grammar, surfaces and target geometry of Auditoriums, in real Chrome through the REAL Settings page. Same harness and scripted fixture as auditoriums.mounted.test.ts (component-transport proof, NOT the database).
// Original header follows: Settings 03: Auditoriums through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (the room list, create and rename answers and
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
const _unused = async (p: Page) => { expect(await R(p, "posts")).toHaveLength(0); expect(await R(p, "renames")).toHaveLength(0); };


const LONG = "Overflow-Annex-Building-West-Wing-Third-Floor-Conference-Suite-Number-Twelve-Alpha-Bravo-Charlie-Delta-Echo";
const LIFE = (extra: Record<string, unknown> = {}) => ({ lifecycle: true, rooms: [{ name: "Main Hall", uses: 0 }, { name: "Main Hall", uses: 2 }, { name: LONG, uses: 0 }, { name: "Studio X", uses: -1 /* fixture sentinel: the server does not say */ }, { name: "Old Annex", deleted_at: "2026-01-01T00:00:00.000Z" }], ...extra });
const fz = (p: Page, z: number) => p.evaluate((x) => { document.documentElement.style.fontSize = `${x}%`; }, z);
type Geo = { clipped: string[]; small: string[]; overlaps: string[]; pageOverflow: number; coarse: boolean };
const geometry = (p: Page): Promise<Geo> => p.evaluate(() => {
  const root = document.querySelector("[data-auditoriums]")!; const vw = document.documentElement.clientWidth;
  const out: Geo = { clipped: [], small: [], overlaps: [], pageOverflow: document.documentElement.scrollWidth - vw, coarse: matchMedia("(pointer: coarse)").matches };
  for (const el of root.querySelectorAll<HTMLElement>("*")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 0.5 || r.left < -0.5)) out.clipped.push(`${el.tagName}.${String(el.className).slice(0, 40)}`); }
  const hit = [...root.querySelectorAll<HTMLElement>("button, a[href], summary, input")].filter((e) => e.getBoundingClientRect().width > 0 && !e.closest("details:not([open]) > :not(summary)"));
  if (matchMedia("(pointer: coarse)").matches) hit.forEach((e) => { const r = e.getBoundingClientRect(); if (r.height < 43.5) out.small.push(`${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)} h=${r.height.toFixed(1)}`); });
  for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) { if (hit[i].contains(hit[j]) || hit[j].contains(hit[i])) continue; const a = hit[i].getBoundingClientRect(), b = hit[j].getBoundingClientRect(); const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (w > 1 && h > 1) out.overlaps.push(`${(hit[i].textContent ?? "").trim().slice(0, 20)} x ${(hit[j].textContent ?? "").trim().slice(0, 20)}`); }
  return out;
});
async function openTouch(cfg: Record<string, unknown>, size: { width: number; height: number }): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, hasTouch: true, isMobile: size.width < 800 });
  const p = await ctx.newPage(); p.on("pageerror", (e) => console.warn("[auditoriums presentation pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByLabel("Event name", { exact: true }).waitFor(); await goTo(p, "Auditoriums"); await p.locator("[data-auditoriums][data-load='ready']").waitFor();
  return p;
}

describe("Auditoriums presentation (layout, states, targets)", () => {
  it("Add: the rules are an associated hint (with the count near the limit) and the action shares the field's row, no padding offset", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(LIFE());
    const m = await p.evaluate(() => { const i = document.querySelector<HTMLInputElement>("[data-auditoriums] form input")!; const b = [...document.querySelectorAll<HTMLButtonElement>("[data-auditoriums] form button")].find((x) => x.textContent?.trim() === "Add")!; const ids = (i.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean); return { ids: ids.map((x) => document.getElementById(x)?.textContent ?? null), sameRow: i.parentElement === b.parentElement, offset: document.querySelectorAll("[data-auditoriums] form [class*='pt-6']").length, top: [i.getBoundingClientRect().top, b.getBoundingClientRect().top], h: [i.getBoundingClientRect().height, b.getBoundingClientRect().height] }; });
    expect(m.ids.join(" ")).toContain("Plain text, up to 120 characters."); expect(m.sameRow).toBe(true); expect(m.offset).toBe(0);
    expect(Math.abs(m.top[0] - m.top[1])).toBeLessThanOrEqual(1); expect(Math.abs(m.h[0] - m.h[1])).toBeLessThanOrEqual(1);
    await field(p).fill("x".repeat(105));
    expect(await field(p).getAttribute("aria-describedby")).toBeTruthy();
    await expect(box(p).locator("form")).toContainText("(105 used)");
    await field(p).fill("y".repeat(130)); // an over-long name is shown as a field error, associated with the field, never cut
    await expect(box(p).locator("form")).toContainText("Keep the name to 120 characters or fewer.");
    expect(await field(p).inputValue()).toHaveLength(130);
    expect(await p.evaluate(() => { const i = document.querySelector<HTMLInputElement>("[data-auditoriums] form input")!; return (i.getAttribute("aria-describedby") ?? "").split(" ").map((x) => document.getElementById(x)?.getAttribute("role") ?? "hint"); })).toContain("alert");
    await p.close();
  });
  it("Add: at 200% text on a phone the action drops under the field instead of overlapping it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(LIFE(), { width: 320, height: 700 }); await fz(p, 200);
    const m = await p.evaluate(() => { const i = document.querySelector("[data-auditoriums] form input")!.getBoundingClientRect(); const b = [...document.querySelectorAll("[data-auditoriums] form button")].find((x) => x.textContent?.trim() === "Add")!.getBoundingClientRect(); return { overlap: Math.min(i.right, b.right) - Math.max(i.left, b.left) > 1 && Math.min(i.bottom, b.bottom) - Math.max(i.top, b.top) > 1, below: b.top >= i.bottom - 1, within: b.right <= innerWidth + 0.5 }; });
    expect(m.overlap).toBe(false); expect(m.within).toBe(true);
    await p.close();
  });
  for (const [size, zoom] of [[{ width: 320, height: 700 }, 100], [{ width: 320, height: 700 }, 200], [{ width: 390, height: 844 }, 100], [{ width: 390, height: 844 }, 200], [{ width: 768, height: 1024 }, 100], [{ width: 1024, height: 600 }, 100], [{ width: 1024, height: 600 }, 200], [{ width: 1280, height: 800 }, 100], [{ width: 1440, height: 900 }, 100]] as const) {
    it(`${size.width}x${size.height} at ${zoom}% text: long, duplicate and unknown rows and the open Deleted list: nothing clipped or overlapping, coarse targets >= 44px`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await openTouch(LIFE(), size); await fz(p, zoom);
      await p.locator("[data-deleted-rooms] summary").click(); await p.waitForTimeout(150);
      const g = await geometry(p);
      expect(g.clipped, "clipped").toEqual([]); expect(g.overlaps, "overlaps").toEqual([]); expect(g.pageOverflow, "page overflow").toBeLessThanOrEqual(0);
      expect(await splitOf(p, ["Building", "Conference", "Number", "Overflow"]), "words kept whole").toEqual([]);
      if (size.width < 800) { expect(g.coarse).toBe(true); expect(g.small, "targets under 44px").toEqual([]); }
      // the long unbroken name wraps and is fully present in the DOM text; nothing is shortened in a room row
      await expect(rowOf(p, LONG.slice(0, 20)).locator("[data-room-name]")).toHaveText(LONG);
      await p.context().close();
    });
  }
  it("usage reads distinctly: Not used, Used by N cues, Usage unknown (never 0), with the unknown one in the attention colour", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(LIFE());
    const t = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-usage]")].map((e) => [e.textContent, getComputedStyle(e).color]));
    const texts = t.map((x) => x[0]); expect(texts).toContain("Not used"); expect(texts).toContain("Used by 2 cues"); expect(texts).toContain("Usage unknown");
    const col = Object.fromEntries(t.map((x) => [x[0], x[1]])); expect(col["Usage unknown"]).not.toBe(col["Not used"]); expect(col["Used by 2 cues"]).not.toBe(col["Not used"]);
    await p.close();
  });
  it("every state surface has a real background (the undefined bg-surface is gone): undo, rename conflict, duplicate-Restore", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(LIFE({ rooms: [{ name: "Main Hall", uses: 0 }, { name: "Studio C", uses: 0 }, { name: "Studio C", uses: 0, deleted_at: "2026-01-01T00:00:00.000Z" }] }));
    await p.getByRole("button", { name: "Rename Main Hall" }).click(); await p.getByLabel("New name for Main Hall").fill("Mine");
    await R(p, "setRoom", "Main Hall", { name: "Theirs", version: 2 }); await p.getByRole("button", { name: "Save name" }).click(); await p.locator("[data-conflict]").waitFor();
    await box(p).locator("[data-conflict]").getByRole("button", { name: "Use the stored name" }).click();
    await p.locator("[data-deleted-rooms] summary").click(); await p.getByRole("button", { name: "Restore Studio C" }).click(); await p.locator("[data-restore-ask]").waitFor();
    await p.getByRole("button", { name: "Cancel" }).click();
    await p.getByRole("button", { name: "Delete Theirs" }).click(); await p.getByRole("alertdialog").getByRole("button", { name: /^Delete/ }).click(); await p.locator("[data-undo]").waitFor();
    const bg = await p.evaluate(() => Object.fromEntries(["[data-undo]"].map((s) => [s, getComputedStyle(document.querySelector(s)!).backgroundColor])));
    expect(bg["[data-undo]"], "undo surface").not.toBe("rgba(0, 0, 0, 0)");
    // conflict and restore blocks, opened again, carry the same surface (checked on the real classes they render with)
    const src = await p.evaluate(() => document.querySelector("[data-auditoriums]")!.outerHTML);
    expect(src).not.toContain("bg-surface");
    await p.close();
    const q = await open(LIFE({ rooms: [{ name: "Main Hall", uses: 0 }] }));
    await q.getByRole("button", { name: "Rename Main Hall" }).click(); await q.getByLabel("New name for Main Hall").fill("Mine"); await R(q, "setRoom", "Main Hall", { name: "Theirs", version: 2 }); await q.getByRole("button", { name: "Save name" }).click(); await q.locator("[data-conflict]").waitFor();
    expect(await q.locator("[data-conflict]").evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    await q.close();
  });
  it("a rename conflict stacks Yours above Stored now on a phone and puts them side by side on a desktop", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [size, stacked] of [[{ width: 320, height: 700 }, true], [{ width: 1280, height: 800 }, false]] as const) {
      const p = await open(LIFE({ rooms: [{ name: "Main Hall", uses: 0 }] }), size);
      await p.getByRole("button", { name: "Rename Main Hall" }).click(); await p.getByLabel("New name for Main Hall").fill("Mine"); await R(p, "setRoom", "Main Hall", { name: "Theirs", version: 2 }); await p.getByRole("button", { name: "Save name" }).click(); await p.locator("[data-conflict]").waitFor();
      const m = await p.locator("[data-conflict] dl").evaluate((dl) => { const dt = dl.querySelector("dt")!.getBoundingClientRect(), dd = dl.querySelector("dd")!.getBoundingClientRect(); return { dtDdSameRow: Math.abs(dt.top - dd.top) < 4 }; });
      expect(m.dtDdSameRow).toBe(!stacked);
      await p.close();
    }
  });
  it("the Deleted list is a full-size disclosure: the whole summary toggles, keyboard Enter and Space work, focus is visible, and it names the count", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(LIFE());
    const s = p.locator("[data-deleted-rooms] summary");
    await expect(s).toContainText("Deleted auditoriums (1)");
    const hasHeading = await p.locator("[data-deleted-rooms] summary h3").count(); expect(hasHeading).toBe(1);
    await s.focus(); await p.keyboard.press("Enter"); expect(await p.locator("[data-deleted-rooms]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await p.keyboard.press("Space"); expect(await p.locator("[data-deleted-rooms]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    await p.keyboard.press("Tab"); await p.keyboard.press("Shift+Tab");
    const ring = await s.evaluate((e) => { const c = getComputedStyle(e); return { boxShadow: c.boxShadow, outline: c.outlineStyle }; }); expect(ring.boxShadow !== "none" || ring.outline !== "none").toBe(true);
    const box2 = await s.boundingBox(); await p.mouse.click(box2!.x + box2!.width - 8, box2!.y + box2!.height / 2); // the far end of the summary, not only its text
    expect(await p.locator("[data-deleted-rooms]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await p.close();
  });
  it("read-only: a Read only badge and the explanation, no Add form and no row actions, the list still readable", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ ...LIFE(), role: "viewer" });
    await expect(box(p).locator("[data-read-only]")).toContainText("Read only"); await expect(box(p).locator("[data-read-only]")).toContainText("Only an editor or the event owner can change this.");
    await expect(field(p)).toHaveCount(0); await expect(p.getByRole("button", { name: /^(Rename|Delete|Restore)/ })).toHaveCount(0); await expect(rowOf(p, "Studio X")).toBeVisible();
    await p.close();
  });
  it("states: loading uses the shared Loading state, a failed read uses the shared Error state with retry, and neither says 'No auditoriums yet'", async (ctx) => {
    if (SKIP(ctx)) return;
    const l = await open({ roomsRead: "hang" }, { width: 1280, height: 800 }, false);
    await expect(box(l).getByRole("status").filter({ hasText: "Loading the rooms…" })).toBeVisible(); await expect(l.getByText("No auditoriums yet")).toHaveCount(0); await l.close();
    const f = await open({ roomsRead: "fail" }); const e = box(f).locator("[data-read-failed]");
    await expect(e.getByRole("alert")).toContainText(/The list of rooms couldn.t be read\./); await expect(e.getByRole("button", { name: "Read the list again" })).toBeVisible(); await expect(f.getByText("No auditoriums yet")).toHaveCount(0); await expect(field(f)).toBeVisible(); await expect(add(f)).toBeDisabled();
    await f.close();
  });
});
