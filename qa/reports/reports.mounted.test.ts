// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

// Mounted tests of the ACTUAL Reports screen (components/insight/operational-reports.tsx) over a hand-answered fake of the reports routes (qa/reports/fixture.ts).
// Controlled transport: they prove the screen's own show selection, read lifecycle, identity handling, validation and layout. They are not a database, permission or real-account proof.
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

interface Opts { baseline?: string; hold?: boolean; long?: boolean; shows?: { id: string; label: string }[]; status?: string; clock?: boolean; width?: number; height?: number; big?: boolean; wait?: boolean }
async function open(o: Opts = {}): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: o.width ?? 1200, height: o.height ?? 750 } });
  await p.bringToFront();
  if (o.clock) await p.clock.install();
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  (p as unknown as { errors: string[] }).errors = errors;
  if (o.big) await p.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "32px"; }); });
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ hold: !!o.hold, long: !!o.long, shows: o.shows, status: o.status, baseline: o.baseline }))}`);
  if (!o.hold && o.wait !== false) await p.locator("[data-report-meta]").waitFor();
  return p;
}
/* eslint-disable @typescript-eslint/no-explicit-any -- code run inside the page reaches the fixture's window global */
const R = (p: Page, expr: string) => p.evaluate(`window.__rep.${expr}`);
const reqs = (p: Page) => R(p, "requests.length") as Promise<number>;
const urls = (p: Page) => R(p, "urls()") as Promise<string[]>;
const errs = (p: Page) => (p as unknown as { errors: string[] }).errors;
const manual = (p: Page) => R(p, "state.automatic = false");
/** press a button without Playwright's actionability wait (Refresh is aria-disabled while a read is outstanding) */
const press = (p: Page, name: string) => p.evaluate((n) => { const b = Array.from(document.querySelectorAll("button")).find((x) => x.textContent?.trim() === n); if (!b) throw new Error("no button " + n); b.click(); }, name);
const body = (p: Page) => p.locator("[data-reports]").innerText();
const shot = async (p: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
const KINDS = ["Issued versus run", "Acknowledgements", "Resource exceptions"] as const;
const SHOWS2 = `[{ id: "s1", label: "Morning" }, { id: "s2", label: "Evening" }]`;

describe("Reports screen, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[reports mounted] SKIPPED: ${skipReason}`);
  });

  // ---------------------------------------------------------------- R01
  it("R01: shows that load after mount select the first show and fetch exactly that report; a missing list is loading, never an access refusal, and sends nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ shows: [], status: "loading", wait: false });
    await expect(p.locator("[data-shows-state=loading]")).toBeVisible();
    await press(p, "Refresh");
    await p.waitForTimeout(150);
    expect(await reqs(p)).toBe(0);
    expect(await body(p)).not.toMatch(/access/);
    await p.evaluate(`window.__setShows(${SHOWS2}); window.__setStatus("ready")`);
    await p.locator("[data-report-meta]").waitFor();
    expect(await urls(p)).toEqual(["event-a:issued-vs-run:s1"]);
    expect(await p.locator("select").inputValue()).toBe("s1");
    await p.close();
  });
  it("R01: a valid choice survives list refreshes, removal falls back to a valid show, and another event's list never gets an old or empty show id", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await p.locator("select").selectOption("s2");
    await expect.poll(() => urls(p)).toEqual(["event-a:issued-vs-run:s1", "event-a:issued-vs-run:s2"]);
    await p.evaluate(`window.__setShows([{ id: "s2", label: "Evening" }, { id: "s1", label: "Morning" }])`); // same shows, new array and order
    await p.waitForTimeout(150);
    expect(await reqs(p)).toBe(2);
    expect(await p.locator("select").inputValue()).toBe("s2");
    await p.evaluate(`window.__setShows([{ id: "s1", label: "Morning" }])`); // the chosen show was removed
    await expect.poll(() => urls(p)).toEqual(["event-a:issued-vs-run:s1", "event-a:issued-vs-run:s2", "event-a:issued-vs-run:s1"]);
    await press(p, "Switch event");
    await expect.poll(async () => (await urls(p)).length).toBe(4);
    const all = await urls(p);
    expect(all[3]).toBe("event-b:issued-vs-run:sB1");
    expect(all.some((u) => /:$/.test(u) && u.includes("issued-vs-run"))).toBe(false);
    expect(errs(p)).toEqual([]);
    await p.close();
  });
  it("R01: a failed show-list read and a genuinely empty event are different states; neither sends an invalid request, and the other reports still read", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open({ shows: [], status: "error", wait: false });
    await expect(p.locator("[data-shows-state=error]")).toContainText("not the same as this event having none");
    await press(p, "Refresh");
    await p.waitForTimeout(150);
    expect(await reqs(p)).toBe(0);
    await p.close();
    p = await open({ shows: [], status: "ready", wait: false });
    await expect(p.locator("[data-shows-state=empty]")).toContainText("no shows yet");
    expect(await reqs(p)).toBe(0);
    await p.getByRole("button", { name: "Acknowledgements", exact: true }).click(); // needs no show
    await p.locator("[data-report-meta]").waitFor();
    expect(await urls(p)).toEqual(["event-a:acknowledgements:"]);
    await p.close();
  });

  // ---------------------------------------------------------------- R02
  it("R02: an account change clears the previous account's report at once and starts one new read; an older answer cannot repopulate it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await p.getByRole("button", { name: "Acknowledgements", exact: true }).click();
    await expect(p.locator("[data-reports]")).toContainText("owner-marker-event-a");
    await manual(p);
    await press(p, "Switch account");
    await expect(p.locator("[data-user]")).toHaveText("viewer");
    expect(await body(p)).not.toContain("owner-marker");
    expect(await p.locator("[data-report-meta]").count()).toBe(0);
    await expect.poll(() => reqs(p)).toBe(3);
    await R(p, `answer(2, 403, { ok: false })`);
    await expect(p.getByRole("alert")).toContainText("don't have access");
    expect(await body(p)).not.toContain("owner-marker");
    expect(errs(p)).toEqual([]);
    await p.close();
  });
  it("R02: an owner-era answer arriving after the switch to a viewer is ignored; another event never shows the previous event's report", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open({ hold: true });
    await R(p, "answer(0)");
    await p.getByRole("button", { name: "Acknowledgements", exact: true }).click();
    await expect.poll(() => reqs(p)).toBe(2);
    await press(p, "Switch account");
    await expect.poll(() => reqs(p)).toBe(3);
    await R(p, "answer(1)"); // the owner-era read, late
    await p.waitForTimeout(100);
    expect(await body(p)).not.toContain("owner-marker");
    await R(p, `answer(2, 200, window.__rep.okBody("acknowledgements", "viewer"))`);
    await expect(p.locator("[data-reports]")).toContainText("owner-marker-viewer");
    await p.close();
    p = await open();
    await manual(p);
    await press(p, "Switch event");
    await expect.poll(() => reqs(p)).toBe(2);
    expect(await p.locator("[data-report-meta]").count()).toBe(0);
    expect(await body(p)).not.toContain("Opening event-a");
    await R(p, "answer(1)");
    await expect(p.locator("[data-reports]")).toContainText("Opening event-b");
    await p.close();
  });
  it("R02: sign-out clears the report and sends no read; 401, 403 and 404 remove what was loaded; unmount ignores late answers; Refresh is one read at a time", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open();
    await press(p, "Sign out");
    await expect(p.getByRole("alert")).toContainText("signed out");
    expect(await p.locator("[data-report-meta]").count()).toBe(0);
    expect(await reqs(p)).toBe(1);
    await p.close();
    for (const status of [401, 403, 404]) {
      p = await open();
      await manual(p);
      await press(p, "Refresh");
      await expect.poll(() => reqs(p)).toBe(2);
      await R(p, `answer(1, ${status}, { ok: false })`);
      await expect(p.getByRole("alert")).toContainText("don't have access");
      expect(await p.locator("[data-report-meta]").count()).toBe(0);
      await p.close();
    }
    p = await open();
    await manual(p);
    await press(p, "Refresh"); await press(p, "Refresh"); await press(p, "Refresh");
    await expect.poll(() => reqs(p)).toBe(2);
    expect(await R(p, "maxOutstanding")).toBe(1);
    await p.evaluate("window.__unmount()");
    await R(p, "answer(1)");
    await p.waitForTimeout(100);
    expect(errs(p)).toEqual([]);
    expect(await R(p, "state.writes.length")).toBe(0);
    await p.close();
  }, 60_000);

  // ---------------------------------------------------------------- R03
  it("R03: a 200 with no report, no metadata or wrong rows is a recoverable error for EACH report kind, never a crash or a clean report; unreadable JSON too; Try again recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ hold: true });
    await R(p, "answer(0, 200, { ok: true })");
    await expect(p.getByRole("alert")).toContainText("wasn't in the expected form");
    expect(await p.locator("[data-reports]").count()).toBe(1);
    const BAD: Record<string, string[]> = {
      "Issued versus run": [`{ ok: true, report: { rows: [] } }`, `{ ...window.__rep.okBody("issued-vs-run","x"), report: { ...window.__rep.okBody("issued-vs-run","x").report, asOf: "nope" } }`, `{ ...window.__rep.okBody("issued-vs-run","x"), report: { ...window.__rep.okBody("issued-vs-run","x").report, rows: [{ name: 5 }] } }`, `{ ...window.__rep.okBody("issued-vs-run","x"), report: { ...window.__rep.okBody("issued-vs-run","x").report, limits: "none" } }`, `{ ...window.__rep.okBody("issued-vs-run","x"), report: { ...window.__rep.okBody("issued-vs-run","x").report, complete: "yes" } }`],
      Acknowledgements: [`{ ok: true, report: { rows: [] } }`, `{ ...window.__rep.okBody("acknowledgements","x"), report: { ...window.__rep.okBody("acknowledgements","x").report, counts: {} } }`, `{ ...window.__rep.okBody("acknowledgements","x"), report: { ...window.__rep.okBody("acknowledgements","x").report, rows: [{ who: "a", hasAccount: "y", state: "acknowledged", at: null }] } }`],
      "Resource exceptions": [`{ ok: true, report: { rows: [] } }`, `{ ...window.__rep.okBody("resource-exceptions","x"), report: { ...window.__rep.okBody("resource-exceptions","x").report, rows: [{ requirement: "m", kind: "k", state: "weird", owner: null, why: null, by: null, at: null }] } }`, `{ ...window.__rep.okBody("resource-exceptions","x"), report: { ...window.__rep.okBody("resource-exceptions","x").report, rows: {} } }`],
    };
    let n = 0;
    for (const kind of KINDS) {
      if (kind !== "Issued versus run") { await p.getByRole("button", { name: kind, exact: true }).click(); n++; await expect.poll(() => reqs(p)).toBe(n + 1); await R(p, `answer(${n}, 200, { ok: true })`); await expect(p.getByRole("alert")).toContainText("expected form"); }
      for (const b of BAD[kind]) {
        await press(p, "Try again"); n++;
        await expect.poll(() => reqs(p)).toBe(n + 1);
        await R(p, `answer(${n}, 200, ${b})`);
        await expect(p.getByRole("alert")).toContainText("Couldn't read this report");
        expect(await p.locator("[data-report-meta]").count()).toBe(0);
      }
    }
    await press(p, "Try again"); n++;
    await expect.poll(() => reqs(p)).toBe(n + 1);
    await R(p, `answerRaw(${n}, "<html>not json")`);
    await expect(p.getByRole("alert")).toContainText("expected form");
    await press(p, "Try again"); n++;
    await expect.poll(() => reqs(p)).toBe(n + 1);
    await R(p, `answer(${n})`);
    await expect(p.locator("[data-report-meta]")).toBeVisible();
    expect(errs(p)).toEqual([]);
    await p.close();
  }, 90_000);
  it("R03: a failed or malformed refresh keeps only this context's last good report, marked stale with its own read time; a hung read reaches a visible failure; recovery clears it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ clock: true });
    await manual(p);
    await press(p, "Refresh");
    await expect.poll(() => reqs(p)).toBe(2);
    await R(p, "reject(1)");
    await expect(p.locator("[data-report-failed]")).toContainText("Refresh failed: Couldn't reach the server.");
    await expect(p.locator("[data-report-meta]")).toHaveAttribute("data-stale", "true");
    await expect(p.locator("[data-report-meta]")).toContainText("2026");
    await press(p, "Try again");
    await expect.poll(() => reqs(p)).toBe(3);
    await R(p, "answer(2, 200, { ok: true })");
    await expect(p.locator("[data-report-failed]")).toContainText("expected form");
    await press(p, "Try again"); // headers never arrive
    await expect.poll(() => reqs(p)).toBe(4);
    await p.clock.runFor(10_500);
    await expect(p.locator("[data-report-failed]")).toContainText("No answer in time.");
    await press(p, "Try again"); // headers arrive, the body never finishes
    await expect.poll(() => reqs(p)).toBe(5);
    await R(p, "headersOnly(4)");
    await p.clock.runFor(10_500);
    await expect(p.locator("[data-report-failed]")).toContainText("No answer in time.");
    await expect(p.locator("[data-report-meta]")).toBeVisible();
    await press(p, "Try again");
    await expect.poll(() => reqs(p)).toBe(6);
    await R(p, "answer(5)");
    await expect(p.locator("[data-report-failed]")).toHaveCount(0);
    await expect(p.locator("[data-report-meta]")).toHaveAttribute("data-stale", "false");
    expect(await R(p, "state.writes.length")).toBe(0);
    await p.close();
  }, 60_000);

  // ---------------------------------------------------------------- R05 residual (final body)
  it("R05 residual: an invalid baseline shows the incomplete warning, the specific reason and the unknown-plan empty copy, never 'No cues to compare' as if the show were verified empty; a verified empty show still says so", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open({ baseline: "unknown" });
    await expect(p.locator("[data-incomplete]")).toContainText("This report is incomplete");
    await expect(p.locator("[data-report-meta]")).toHaveAttribute("data-complete", "false");
    await expect(p.locator("[data-report-meta]")).toContainText('unsupported type ("unknown-cue-type")');
    await expect(p.locator("[data-report-meta]")).toContainText("not the same as a show with no cues");
    const text = await body(p);
    expect(text).toContain("Nothing was compared: the plan this run followed is not known.");
    expect(text).not.toContain("No cues to compare.");
    expect(text).not.toContain("not in the plan it followed");
    expect(await p.locator("table").count()).toBe(0);
    await p.close();
    p = await open({ baseline: "empty" });
    await expect(p.locator("[data-report-meta]")).toHaveAttribute("data-complete", "true");
    expect(await body(p)).toContain("No cues to compare.");
    expect(await p.locator("[data-incomplete]").count()).toBe(0);
    await p.close();
  });

  // ---------------------------------------------------------------- R06
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) {
    for (const big of [false, true]) {
      it(`R06: headers and cells of all three reports are readable at ${w}x${hgt}, ${big ? "200%" : "100%"} text, with long names, reasons and timestamps`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ width: w, height: hgt, big, long: true });
        for (const kind of KINDS) {
          if (kind !== "Issued versus run") { await p.getByRole("button", { name: kind, exact: true }).click(); await p.locator("[data-table-region]").waitFor(); await p.waitForTimeout(50); }
          const m = await p.evaluate(() => {
            const vw = document.documentElement.clientWidth;
            const region = document.querySelector("[data-table-region]") as HTMLElement;
            const table = region.querySelector("table") as HTMLElement;
            const ths = Array.from(table.querySelectorAll("th")) as HTMLElement[];
            const tds = Array.from(table.querySelectorAll("td")) as HTMLElement[];
            const rects = ths.map((e) => e.getBoundingClientRect());
            const overlap = rects.some((r, i) => i > 0 && r.left < rects[i - 1].right - 0.5);
            const tr = table.getBoundingClientRect();
            return {
              vw, fs: parseFloat(getComputedStyle(document.documentElement).fontSize), sw: document.documentElement.scrollWidth,
              heads: ths.map((e) => e.textContent), overlap,
              headClipped: ths.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
              headWrapped: ths.filter((e) => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) * 1.6 + 8).map((e) => e.textContent),
              cellClipped: tds.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => (e.textContent ?? "").slice(0, 20)),
              cellOutside: tds.filter((e) => { const r = e.getBoundingClientRect(); return r.right > tr.right + 0.5 || r.left < tr.left - 0.5; }).length,
              cellCount: tds.length, minColumn: Math.min(...rects.map((r) => r.width)),
              region: { tab: region.tabIndex, label: region.getAttribute("aria-label"), role: region.getAttribute("role"), scrolls: region.scrollWidth > region.clientWidth, regionRight: Math.round(region.getBoundingClientRect().right) },
              hiddenOverflow: [region, table, ...ths, ...tds].filter((e) => ["hidden", "clip"].includes(getComputedStyle(e).overflowX)).length,
            };
          });
          expect(m.fs, kind).toBe(big ? 32 : 16);
          expect(m.overlap, `${kind} header overlap`).toBe(false);
          expect(m.headClipped, kind).toEqual([]);
          expect(m.headWrapped, kind).toEqual([]);
          expect(m.cellClipped, kind).toEqual([]);
          expect(m.cellOutside, kind).toBe(0);
          expect(m.cellCount, kind).toBeGreaterThanOrEqual(m.heads.length);
          expect(m.hiddenOverflow, kind).toBe(0);
          expect(m.region.tab, kind).toBe(0);
          expect(m.region.label, kind).toContain("table");
          expect(m.region.role).toBe("region");
          expect(m.sw, `${kind} page width`).toBeLessThanOrEqual(m.vw);
          expect(m.region.regionRight, kind).toBeLessThanOrEqual(m.vw);
          expect(await splitOf(p, ["Acknowledgements"]), "words kept whole").toEqual([]);
          if (w === 320) expect(m.region.scrolls, `${kind} needs its scroll region at 320`).toBe(true);
          await shot(p, `reports-${kind.split(" ")[0].toLowerCase()}-${w}x${hgt}-${big ? "200" : "100"}`);
        }
        await p.close();
      }, 60_000);
    }
  }
  it("R06: the labelled scroll region is reachable and scrolls from the keyboard at 320px and 200% text", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ width: 320, height: 700, big: true, long: true });
    await p.locator("[data-table-region]").focus();
    expect(await p.evaluate(() => document.activeElement?.getAttribute("data-table-region") !== null)).toBe(true);
    await p.keyboard.press("ArrowRight"); await p.keyboard.press("ArrowRight");
    await expect.poll(() => p.locator("[data-table-region]").evaluate((e) => e.scrollLeft)).toBeGreaterThan(0); // the browser scrolls smoothly
    await p.close();
  });
});
