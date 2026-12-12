// @vitest-environment node
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";
import { parseCueSheet } from "@/lib/parse-cuesheet";

vi.setConfig({ testTimeout: 40_000 });
// Help H01–H05, mounted: the real HelpView in Chromium (no shared shell, auth or router; no network is expected). Fixture evidence, not a live walkthrough.
const SHOTS = process.env.H_SHOTS_DIR ?? "";
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-help.tsx"), path.join(__dirname, "help-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const open = async (size = { width: 1024, height: 800 }, coarse = false): Promise<Page> => {
  const page = await browser!.newPage({ viewport: size, hasTouch: coarse, isMobile: coarse });
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#{}`);
  await page.locator("[data-help]").waitFor();
  return page;
};
const shot = async (p: Page, n: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${n}.png`), fullPage: true }); };
const bring = (p: Page) => p.getByRole("button", { name: "Bring a plan in", exact: true }).click();

describe("H01: the real Excel button's file", () => {
  it("downloads bytes that the real parser reads as the four sample cues with exact times and durations; CSV agrees; nothing is written", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    const writes: string[] = [];
    p.on("request", (r) => { if (["POST", "PUT", "PATCH", "DELETE"].includes(r.method())) writes.push(r.url()); });
    await bring(p);
    const x = p.waitForEvent("download");
    await p.getByRole("button", { name: "Download a sample (Excel)", exact: true }).click();
    const dl = await x;
    const bytes = readFileSync((await dl.path())!);
    const progs = parseCueSheet(bytes).programs;
    expect(progs.map((c) => [c.start_time, c.end_time, c.duration])).toEqual([["9:00 AM", "9:05 AM", 5], ["9:05 AM", "9:25 AM", 20], ["9:25 AM", "9:30 AM", 5], ["9:30 AM", "10:00 AM", 30]]);
    expect(progs.map((c) => c.name)).toEqual(["Welcome and housekeeping", "Opening keynote", "Sponsor video", "Panel discussion"]);
    const c = p.waitForEvent("download");
    await p.getByRole("button", { name: "Download a sample (CSV)", exact: true }).click();
    const csv = readFileSync((await (await c).path())!, "utf8");
    for (const t of ['"09:00","09:05","5"', '"09:05","09:25","20"', '"09:25","09:30","5"', '"09:30","10:00","30"']) expect(csv).toContain(t);
    expect(writes).toEqual([]);
  });
});

describe("H02: the cue-change lesson", () => {
  it("names the 09:30 clash and says to resolve it before issuing", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await p.getByRole("button", { name: "A cue changes", exact: true }).click();
    const t = await p.locator("[data-demo-outcome]").innerText();
    expect(t).toContain("overlap by 5 minutes");
    expect(t).toContain("Resolve the 09:30 clash before you issue anything");
    expect(t).toContain("This is a sample plan");
    await shot(p, "help-clash");
  });
});

describe("H03: pasted header rows", () => {
  it("a quoted comma stays in its header; the mapping lists three columns", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await bring(p);
    await p.getByLabel(/Paste the first row/).fill('"Camera Angle, Wide",Title,Start');
    const m = p.locator("[data-mapping]");
    await expect(m.locator("li")).toHaveCount(3);
    await expect(m).toContainText("Camera Angle, Wide");
    await expect(p.locator("[data-header-error]")).toHaveCount(0);
    await expect(p.locator("#mapping-note")).toContainText("provisional");
  });
  it("malformed quoting shows a local error and no invented columns", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await bring(p);
    await p.getByLabel(/Paste the first row/).fill('"Camera Angle, Wide,Title,Start');
    await expect(p.locator("[data-header-error]")).toContainText("No columns were guessed");
    await expect(p.locator("[data-mapping]")).toHaveCount(0);
    await p.getByLabel(/Paste the first row/).fill("Cue No;Start;Length");
    await expect(p.locator("[data-mapping] li")).toHaveCount(3);
    await expect(p.locator("[data-header-error]")).toHaveCount(0);
  });
});

describe("H04: the import link is honest", () => {
  it("names this event's Plan, says where Import cue sheet is, and points to Your events for a practice event; links are event-safe", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await bring(p);
    const plan = p.getByRole("link", { name: "Open this event's Plan" });
    await expect(plan).toHaveAttribute("href", "/e/event-1/operator/cue-sheet");
    await expect(p.getByRole("link", { name: /Your events/ })).toHaveAttribute("href", "/dashboard");
    await expect(p.getByRole("link", { name: "Open the import" })).toHaveCount(0);
    const where = await p.locator("[data-import-where]").innerText();
    expect(where).toContain("opens THIS event");
    expect(where).toContain("Import cue sheet");
    expect(where).toContain("Nothing is created for you");
  });
});

describe("H05: controls use the shared Button sizing", () => {
  const targets = (p: Page) => p.locator("[data-help] button[aria-pressed]").evaluateAll((xs) => xs.map((x) => ({ n: x.textContent, h: x.getBoundingClientRect().height, pressed: x.getAttribute("aria-pressed") })));
  it("coarse pointer: topic, situation and role controls are at least 44px, with aria-pressed and a visible focus ring", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ width: 390, height: 844 }, true);
    expect(await p.evaluate(() => matchMedia("(pointer:coarse)").matches)).toBe(true);
    const t = await targets(p);
    expect(t.length).toBe(4 + 3 + 3);
    for (const x of t) expect(x.h, String(x.n)).toBeGreaterThanOrEqual(43.5);
    expect(t.filter((x) => x.pressed === "true")).toHaveLength(3);
    await p.getByRole("group", { name: "Help topics" }).getByRole("button").first().focus();
    const ring = await p.evaluate(() => getComputedStyle(document.activeElement as Element).boxShadow);
    expect(ring).not.toBe("none");
    await p.keyboard.press("Tab"); await p.keyboard.press("Enter");
    await expect(p.getByRole("button", { name: "Bring a plan in", exact: true })).toHaveAttribute("aria-pressed", "true");
    await shot(p, "help-coarse-390");
  });
  it("fine pointer keeps the compact size", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    for (const x of await targets(p)) expect(x.h).toBeLessThan(40);
  });
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) for (const big of [false, true]) {
    it(`containment of every topic at ${w}x${hgt}${big ? " with 200% text" : ""} (coarse pointer)`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ width: w, height: hgt }, true);
      if (big) await p.addStyleTag({ content: "html{font-size:200% !important}" });
      await p.getByRole("button", { name: "A cue changes", exact: true }).click();
      for (const topic of ["Try it", "Bring a plan in", "Rehearse first", "What it does and doesn't do"]) {
        await p.getByRole("button", { name: topic, exact: true }).click();
        if (topic === "Bring a plan in") await p.getByLabel(/Paste the first row/).fill("A".repeat(150) + ",Title");
        const bad = await p.evaluate(() => {
          const vw = document.documentElement.clientWidth; const out: string[] = [];
          for (const el of Array.from(document.querySelectorAll("[data-help] :is(h1,h2,p,li,span,label,button,a,dt,dd,textarea)"))) {
            const r = el.getBoundingClientRect(); if (!r.width && !r.height) continue;
            const n = `${el.tagName}:${(el.textContent ?? "").trim().slice(0, 24)}`;
            if (r.left < -0.5 || r.right > vw + 0.5) out.push(`outside ${n}`);
            if (getComputedStyle(el).overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.tagName !== "TEXTAREA") out.push(`clipped ${n}`);
            if (parseFloat(getComputedStyle(el).fontSize) < 11) out.push(`small ${n}`);
          }
          if (document.documentElement.scrollWidth > vw + 1) out.push("page scrolls sideways");
          return out;
        });
        expect(bad, `${topic}`).toEqual([]);
      }
      await shot(p, `help-${w}x${hgt}${big ? "-200" : ""}`);
    });
  }
});
