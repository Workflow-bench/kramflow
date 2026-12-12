// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Mounted tests of the ACTUAL Departments screen (components/lens/lens-view.tsx) over a hand-answered fake of the /lens route (qa/departments/fixture.ts).
// Controlled transport: it proves the screen's own read lifecycle, keyboard, review and layout behaviour. It is not a database, permission or real-account proof;
// those are covered by the real HTTP checks on the local stack (see the handoff).
const SHOTS = process.env.READINESS_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry.tsx"), path.join(__dirname, "fixture.ts"));
  browser = prepared.browser ?? null;
  skipReason = prepared.skipReason ?? null;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function open(opts: { hang?: boolean; width?: number; height?: number; big?: boolean } = {}): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: opts.width ?? 1200, height: opts.height ?? 750 } });
  await p.bringToFront();
  await p.clock.install();
  const errors: string[] = [];
  p.on("pageerror", (e) => { if (!/channel is not a function/.test(String(e))) errors.push(String(e)); }); // the real store's realtime subscription has no fake backend here
  (p as unknown as { errors: string[] }).errors = errors;
  if (opts.big) await p.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "32px"; }); });
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ hang: !!opts.hang }))}`);
  if (!opts.hang) await p.getByRole("tab", { name: "Audio", exact: true }).waitFor();
  return p;
}
const L = (p: Page, expr: string) => p.evaluate(`window.__lens.${expr}`);
const manual = (p: Page) => L(p, "state.automatic = false");
const h1 = (p: Page) => p.locator("h1").innerText();
const shot = async (p: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
/* eslint-disable @typescript-eslint/no-explicit-any -- code run inside the page reaches the fixture's window global */
const reqCount = (p: Page) => L(p, "requests.length") as Promise<number>;

describe("Departments screen, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[departments mounted] SKIPPED: ${skipReason}`);
  });

  // ---------------------------------------------------------------- D01
  it("D01: replies that arrive in reverse order never override the latest department or show; the pending view does not present the previous one", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await manual(p);
    await p.getByRole("tab", { name: "Lighting", exact: true }).click();
    // pending: the new choice is selected, and the old department's instructions are not shown as if they were it
    await expect(p.getByRole("tab", { name: "Lighting", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(p.getByText("Loading Lighting…")).toBeVisible();
    await expect(p.getByText("audio-show-a cue 1")).toHaveCount(0);
    await p.getByRole("tab", { name: "Playback", exact: true }).click();
    await L(p, "answer(2)"); // newest first
    await expect(p.locator("h1")).toContainText("Playback");
    await L(p, "answer(1)"); // then the older one
    await p.waitForTimeout(100);
    expect(await h1(p)).toContain("Playback");
    await expect(p.getByText("playback-show-a cue 1")).toBeVisible();
    await expect(p.getByText("lighting-show-a cue 1")).toHaveCount(0);
    // the same for the show
    await p.getByRole("combobox").selectOption("show-b");
    await p.getByRole("combobox").selectOption("show-a");
    const n = await reqCount(p);
    await L(p, `answer(${n - 1})`);
    await L(p, `answer(${n - 2})`);
    await p.waitForTimeout(100);
    expect(await p.getByRole("combobox").inputValue()).toBe("show-a");
    expect(await h1(p)).toContain("Morning");
    expect(await p.locator("h1").innerText()).not.toContain("Evening");
    await p.close();
  }, 60_000);

  it("D01: a hung read (headers or body) reaches an error with Try again within the deadline, one read at a time, then recovers; nothing is written", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ hang: true });
    await p.clock.runFor(10_500);
    await expect(p.getByRole("alert")).toContainText("Couldn't load this view");
    // 65 s of nothing: reads repeat at the poll interval only, never overlapping
    await p.clock.runFor(65_000);
    expect(await L(p, "maxOutstanding")).toBe(1);
    expect(await reqCount(p)).toBeLessThanOrEqual(5);
    // hung BODY: headers arrive, the rest never does
    const n = (await reqCount(p)) - 1;
    await L(p, `headersOnly(${n})`);
    await p.clock.runFor(10_500);
    await expect(p.getByRole("alert")).toBeVisible();
    await p.getByRole("button", { name: "Try again" }).click();
    const m = (await reqCount(p)) - 1;
    await L(p, `answer(${m})`);
    await expect(p.getByRole("tab", { name: "Audio", exact: true })).toBeVisible();
    await expect(p.getByText("audio-show-a cue 1")).toBeVisible();
    expect(await L(p, "state.writes")).toEqual([]);
    await p.close();
  }, 60_000);

  it("D01: a failed refresh keeps only the SAME view, labelled; a failed switch hides the old view; an accepted 401/403/404 removes what was loaded; malformed replies do not crash; a late answer after unmount is ignored", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.getByText("audio-show-a cue 1")).toBeVisible();
    await manual(p);
    // outage on the poll: same view kept with a stale label
    await p.clock.runFor(20_100);
    await L(p, `answer(${(await reqCount(p)) - 1}, 503, { ok: false })`);
    await expect(p.locator("[data-lens-stale]")).toBeVisible();
    await expect(p.getByText("audio-show-a cue 1")).toBeVisible();
    // a malformed 200 is also a failed read
    await p.getByRole("button", { name: "Try again" }).click();
    await L(p, `answerRaw(${(await reqCount(p)) - 1}, "<html>oops</html>")`);
    await expect(p.locator("[data-lens-stale]")).toBeVisible();
    await p.getByRole("button", { name: "Try again" }).click();
    await L(p, `answer(${(await reqCount(p)) - 1}, 200, { ok: true })`); // missing arrays
    await expect(p.locator("[data-lens-stale]")).toBeVisible();
    // a switch that fails: the old department's rows are NOT left standing as if they were the new one
    await p.getByRole("tab", { name: "Stage", exact: true }).click();
    await L(p, `answer(${(await reqCount(p)) - 1}, 500, { ok: false })`);
    await expect(p.getByRole("alert")).toContainText("Couldn't load Stage");
    await expect(p.getByText("audio-show-a cue 1")).toHaveCount(0);
    // recovery
    await p.getByRole("button", { name: "Try again" }).click();
    await L(p, `answer(${(await reqCount(p)) - 1})`);
    await expect(p.getByText("stage-show-a cue 1")).toBeVisible();
    // accepted refusal clears
    for (const status of [401, 403, 404]) {
      await p.clock.runFor(20_100);
      await L(p, `answer(${(await reqCount(p)) - 1}, ${status}, { ok: false })`);
      await expect(p.getByRole("alert")).toContainText("no longer see this view");
      await expect(p.getByText("stage-show-a cue 1")).toHaveCount(0);
      await expect(p.getByRole("tab")).toHaveCount(0);
      await p.getByRole("button", { name: "Try again" }).click();
      await L(p, `answer(${(await reqCount(p)) - 1})`);
      await expect(p.getByText("stage-show-a cue 1")).toBeVisible();
    }
    // unmount with a read outstanding, then answer it: nothing happens
    await p.clock.runFor(20_100);
    const last = (await reqCount(p)) - 1;
    await p.evaluate("window.__unmount()");
    await L(p, `answer(${last})`);
    await p.waitForTimeout(100);
    expect((p as unknown as { errors: string[] }).errors).toEqual([]);
    await p.close();
  }, 90_000);

  // ---------------------------------------------------------------- D02
  it("D02: one tab stop; arrows move focus with wrap and Home/End without choosing or fetching; Enter/Space choose; tab and panel are linked", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    const stops = await p.getByRole("tab").evaluateAll((es) => es.filter((e) => (e as HTMLElement).tabIndex === 0).map((e) => e.textContent));
    expect(stops).toEqual(["Audio"]);
    const before = await reqCount(p);
    await p.getByRole("tab", { name: "Audio", exact: true }).focus();
    await p.keyboard.press("ArrowRight");
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe("Lighting");
    await expect(p.getByRole("tab", { name: "Audio", exact: true })).toHaveAttribute("aria-selected", "true");
    expect(await reqCount(p)).toBe(before); // moving focus fetched nothing
    expect(await p.getByRole("tab").evaluateAll((es) => es.filter((e) => (e as HTMLElement).tabIndex === 0).map((e) => e.textContent))).toEqual(["Lighting"]);
    await p.keyboard.press("End");
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe("Stage");
    await p.keyboard.press("ArrowRight"); // wraps
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe("Audio");
    await p.keyboard.press("ArrowLeft"); // wraps back
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe("Stage");
    await p.keyboard.press("Home");
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe("Audio");
    await p.keyboard.press("ArrowRight");
    await p.keyboard.press("Enter"); // choose Lighting
    await expect(p.getByRole("tab", { name: "Lighting", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(p.getByText("lighting-show-a cue 1")).toBeVisible();
    await p.keyboard.press("ArrowRight");
    await p.keyboard.press("Space"); // choose Playback
    await expect(p.getByRole("tab", { name: "Playback", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(p.getByText("playback-show-a cue 1")).toBeVisible();
    // relationships
    const rel = await p.evaluate(() => {
      const sel = document.querySelector('[role=tab][aria-selected=true]') as HTMLElement;
      const panel = document.getElementById(sel.getAttribute("aria-controls") ?? "");
      return { role: panel?.getAttribute("role"), labelledby: panel?.getAttribute("aria-labelledby"), selId: sel.id, tabs: Array.from(document.querySelectorAll("[role=tab]")).every((t) => t.getAttribute("aria-controls") === panel?.id) };
    });
    expect(rel).toEqual({ role: "tabpanel", labelledby: rel.selId, selId: rel.selId, tabs: true });
    // the focus ring is visible on the focused tab
    await p.keyboard.press("ArrowRight");
    expect(await p.evaluate(() => { const e = document.activeElement as HTMLElement; const s = getComputedStyle(e); return s.outlineStyle !== "none" || s.boxShadow !== "none"; })).toBe(true);
    await shot(p, "dept-tabs-focus");
    await p.close();
  }, 60_000);

  // ---------------------------------------------------------------- D03
  it("D03: review follows the cue, not its position: an insertion or reorder keeps the same cue; a removed cue is reported and nothing else is selected; Next/Previous follow current order; no write is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await p.getByRole("button", { name: "Next", exact: true }).click(); // from "not reviewing" -> first
    await p.getByRole("button", { name: "Next", exact: true }).click(); // second
    const status = () => p.locator("[data-review-status]").innerText();
    expect(await status()).toContain("Reviewing 2. audio-show-a cue 2");
    // a new earlier row arrives on the next poll
    await p.evaluate(() => {
      const s = (window as any).__lens.state;
      const rows = JSON.parse(JSON.stringify((window as any).__lens.reply("audio", "show-a").lens.rows));
      rows.unshift({ ...rows[0], id: "new-cue", title: "NEW DIFFERENT CUE", order: 0 });
      s.rows["audio|show-a"] = rows;
    });
    await p.clock.runFor(20_100);
    await expect(p.getByText("NEW DIFFERENT CUE").first()).toBeVisible();
    expect(await status()).toContain("Reviewing 2. audio-show-a cue 2");
    // Previous/Next follow the CURRENT order: previous of cue 2 is now cue 1
    await p.getByRole("button", { name: "Previous", exact: true }).click();
    expect(await status()).toContain("Reviewing 1. audio-show-a cue 1");
    // reorder: cue 1 moves to the end; still the same cue
    await p.evaluate(() => { const s = (window as any).__lens.state; const rows = s.rows["audio|show-a"]; s.rows["audio|show-a"] = [...rows.slice(0, 1), ...rows.slice(2), rows[1]]; });
    await p.clock.runFor(20_100);
    expect(await status()).toContain("Reviewing 1. audio-show-a cue 1");
    await expect(p.locator('[data-cue="audio-show-a-1"]').getByText("Reviewing", { exact: true })).toBeVisible();
    // the reviewed cue is removed: reported, and no other cue is marked
    await p.evaluate(() => { const s = (window as any).__lens.state; s.rows["audio|show-a"] = s.rows["audio|show-a"].filter((r: { id: string }) => r.id !== "audio-show-a-1"); });
    await p.clock.runFor(20_100);
    const lost = await status();
    expect(lost).toContain("audio-show-a cue 1");
    expect(lost).toContain("no longer in this list");
    await expect(p.getByText("Reviewing", { exact: true })).toHaveCount(0);
    // and then Next starts from the first row of the current list, on purpose
    await p.getByRole("button", { name: "Next", exact: true }).click();
    expect(await status()).toContain("Reviewing 0. NEW DIFFERENT CUE");
    expect(await L(p, "state.writes")).toEqual([]);
    await p.close();
  }, 60_000);

  // ---------------------------------------------------------------- D05
  const LONG = "A".repeat(90) + "_UNBROKEN_FILENAME_".repeat(3) + ".wav";
  const BIG_ROWS = `(window.__lens.state.rows["playback|show-a"] = [1, 2].map((n) => ({ id: "m" + n, order: n, title: "Cue " + n + " " + ${JSON.stringify(LONG)}, sectionLabel: "Section " + ${JSON.stringify(LONG)}, start: null, presenter: null, flags: ["Mic handoff: " + ${JSON.stringify(LONG)}], items: [{ label: "Side screens", text: "Normal instruction" }, { label: "Presenter needs", text: ${JSON.stringify(LONG)} }, { label: "L" + ${JSON.stringify("x".repeat(40))}, text: "short" }], media: [{ cueId: "m" + n, name: ${JSON.stringify(LONG)}, kind: "video", version: 3, approved: n === 1, source: "drive.google.com", destination: "main screen", inPoint: "0:05", outPoint: "1:10", backup: ${JSON.stringify(LONG)} + " v2", backupReady: false }] })))`;
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) {
    for (const big of [false, true]) {
      it(`D05: labels, values and media facts fit at ${w}x${hgt}, ${big ? "200%" : "100%"} text, including long unbroken names`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ width: w, height: hgt, big });
        await p.evaluate(BIG_ROWS);
        await p.getByRole("tab", { name: "Playback", exact: true }).click();
        await p.getByText("Presenter needs").first().waitFor();
        const m = await p.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const scrolls = (el: Element | null) => { for (let n = el; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === "auto" || o === "scroll") return true; } return false; };
          const items = Array.from(document.querySelectorAll("[data-lens] dt, [data-lens] dd, [data-lens] li p, [data-lens] li h2, [data-lens] li strong"));
          const bad = items.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5) && !scrolls(e.parentElement); }).map((e) => `${e.tagName} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)} "${(e.textContent ?? "").slice(0, 25)}"`);
          // text itself is not clipped inside its own box
          const clipped = items.filter((e) => (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => (e.textContent ?? "").slice(0, 25));
          const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
          return { vw, scrollWidth: document.documentElement.scrollWidth, bad, clipped, fs, count: items.length, dd: Array.from(document.querySelectorAll("dd")).map((e) => Math.round(e.getBoundingClientRect().right)) };
        });
        expect(m.fs).toBe(big ? 32 : 16);
        expect(m.count).toBeGreaterThan(8);
        expect(m.bad).toEqual([]);
        expect(m.clipped).toEqual([]);
        expect(m.scrollWidth).toBeLessThanOrEqual(m.vw);
        await shot(p, `dept-fit-${w}x${hgt}-${big ? "200" : "100"}`);
        await p.close();
      }, 60_000);
    }
  }
});
