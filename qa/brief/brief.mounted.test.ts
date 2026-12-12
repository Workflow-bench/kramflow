// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Mounted tests of the ACTUAL Brief screen (components/insight/brief-view.tsx) over a hand-answered fake of the /insight route (qa/brief/fixture.ts).
// Controlled transport: they prove the screen's own read lifecycle, identity handling, validation and layout. They are not a database, permission or real-account proof;
// the real HTTP checks on the local stack are in the handoff's live script.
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

async function open(opts: { hold?: boolean; live?: string; clock?: boolean; long?: boolean; width?: number; height?: number; big?: boolean; wait?: boolean } = {}): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: opts.width ?? 1200, height: opts.height ?? 750 } });
  await p.bringToFront();
  if (opts.clock) await p.clock.install(); // only the deadline tests need a fake page clock
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  (p as unknown as { errors: string[] }).errors = errors;
  if (opts.big) await p.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "32px"; }); });
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ hold: !!opts.hold, long: !!opts.long, live: opts.live }))}`);
  if (!opts.hold && opts.wait !== false) await p.locator("[data-handover]").waitFor();
  return p;
}
const B = (p: Page, expr: string) => p.evaluate(`window.__brief.${expr}`);
const reqs = (p: Page) => B(p, "requests.length") as Promise<number>;
const errs = (p: Page) => (p as unknown as { errors: string[] }).errors;
const manual = (p: Page) => B(p, "state.automatic = false");
const shot = async (p: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
/** press a button without Playwright's actionability wait: Refresh is aria-disabled while a read is outstanding, and a normal click would wait for it to end */
const press = (p: Page, name: string) => p.evaluate((n) => { const b = Array.from(document.querySelectorAll("button")).find((x) => x.textContent?.trim() === n); if (!b) throw new Error("no button " + n); b.click(); }, name);
const text = (p: Page) => p.locator("[data-brief]").innerText();

describe("Brief screen, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[brief mounted] SKIPPED: ${skipReason}`);
  });

  // ---------------------------------------------------------------- B01 (rendering of per-source state)
  it("B01: unknown and not-tracked statements are shown in their own sections and headlines; the approval-request line says not tracked, recorded approvals stay separate", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.locator("[data-handover]")).toContainText("Not known: coordination records couldn't be read");
    await expect(p.locator("[data-risk-note]")).toContainText("incomplete");
    await expect(p.locator("[data-approval-requests]")).toContainText("not tracked here");
    await expect(p.locator("[data-approval-requests]")).not.toContainText(/^0 /);
    await expect(p.locator("[data-executive]")).toContainText("1 recorded on issued versions: Bea (2 cues)");
    expect(await p.locator("[data-takes-control]").getAttribute("data-takes-control")).toBe("false");
    expect(await p.getByRole("button", { name: /take|claim/i }).count()).toBe(0);
    expect(await B(p, "state.writes.length")).toBe(0);
    await p.close();
  });
  it("B01: a null recorded-approvals source is said as unreadable, and a genuinely complete empty risk list may say none", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ hold: true });
    await B(p, `answer(0, 200, window.__brief.valid("event-a", { recordedApprovals: null, executive: { ...window.__brief.valid().executive, risks: [], riskNote: null, approvalsTracked: true } }))`);
    await expect(p.locator("[data-executive]")).toContainText("Recorded approvals couldn't be read.");
    await expect(p.locator("[data-executive]")).toContainText("No critical need or serious incident is recorded.");
    await expect(p.locator("[data-approval-requests]")).toContainText("0 requests waiting.");
    await p.close();
  });

  // ---------------------------------------------------------------- B01 residual: the live pointer cannot be matched to the plan
  for (const mode of ["absent", "cut", "noPointer"] as const) {
    it(`B01 residual (${mode}): the real builder's final body says the live position is not known, in the headline, On air and Next, never "Nothing is running" or "No later cues"`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ live: mode });
      const h = await p.locator("[data-handover]").innerText();
      expect(await p.locator("[data-takes-control]").innerText()).toContain("Where the show is: not known.");
      expect(h).not.toContain("Nothing is running");
      expect(h).not.toContain("No later cues");
      const section = async (t: string) => p.locator("[data-handover] h2", { hasText: t }).locator("xpath=following-sibling::ul[1]").innerText();
      expect(await section("On air now")).toMatch(/^Not known:/);
      expect(await section("Next")).toMatch(/^Not known:/);
      await expect(p.locator("[data-unavailable]")).toContainText(mode === "noPointer" ? "current cue isn't recorded" : "no such cue");
      expect(await section("Critical needs not ready")).toContain("No critical blockers"); // other known facts are kept
      await p.close();
    });
  }
  it("B01 residual controls: a valid current cue and a true idle record keep their statements", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open({ live: "valid" });
    await expect(p.locator("[data-takes-control]")).toContainText("On air: Opening.");
    expect(await p.locator("[data-handover]").innerText()).not.toContain("Not known: where the live show");
    await p.close();
    p = await open({ live: "idle" });
    await expect(p.locator("[data-takes-control]")).toContainText("Nothing is running.");
    await expect(p.locator("[data-unavailable]")).not.toContainText("live position can't be described");
    await p.close();
  });

  // ---------------------------------------------------------------- B02
  it("B02: an account change clears the previous account's brief at once, starts one new read, and an older answer cannot repopulate it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.locator("[data-executive]")).toContainText("OWNER ONLY event-a");
    await manual(p);
    await p.getByRole("button", { name: "Switch account", exact: true }).click();
    await expect(p.locator("[data-user]")).toHaveText("viewer");
    expect(await p.locator("[data-executive]").count()).toBe(0); // owner-only content is gone before the new answer
    expect(await text(p)).not.toContain("OWNER ONLY");
    await expect.poll(() => reqs(p)).toBe(2);
    await B(p, `answer(1, 200, window.__brief.valid("viewer", { executive: null, executiveNote: "The executive overview is for people who can issue plan versions." }))`);
    await expect(p.locator("[data-executive]")).toContainText("issue plan versions");
    expect(await text(p)).not.toContain("OWNER ONLY");
    expect(errs(p)).toEqual([]);
    await p.close();
  });
  it("B02: an owner answer that arrives after the switch to a viewer is ignored", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ hold: true });
    await p.getByRole("button", { name: "Switch account", exact: true }).click();
    await expect.poll(() => reqs(p)).toBe(2);
    await B(p, "answer(0)"); // the owner-era read, late
    await p.waitForTimeout(100);
    expect(await text(p)).not.toContain("OWNER ONLY");
    await expect(p.getByRole("status").first()).toContainText("Loading");
    await B(p, `answer(1, 200, window.__brief.valid("viewer", { executive: null, executiveNote: "Viewer note" }))`);
    await expect(p.locator("[data-executive]")).toContainText("Viewer note");
    await p.close();
  });
  it("B02: another event shows a pending state, never the previous event's brief, and a late answer for the old event is ignored", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await manual(p);
    await p.getByRole("button", { name: "Switch event", exact: true }).click();
    await expect.poll(() => reqs(p)).toBe(2);
    expect(await p.locator("[data-executive]").count()).toBe(0);
    expect(await text(p)).not.toContain("event-a");
    await B(p, "answer(1)");
    await expect(p.locator("[data-executive]")).toContainText("OWNER ONLY event-b");
    expect(await text(p)).not.toContain("OWNER ONLY event-a");
    await p.close();
  });
  it("B02: signing out clears the brief and sends no read; 401, 403 and 404 each remove what was loaded and an older held success cannot override a refusal; unmount ignores late answers", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open();
    await p.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(p.getByRole("alert")).toContainText("signed out");
    expect(await p.locator("[data-executive]").count()).toBe(0);
    expect(await reqs(p)).toBe(1);
    await p.close();
    for (const status of [401, 403, 404]) {
      p = await open({ hold: true });
      await B(p, "answer(0)"); // first load succeeds
      await p.locator("[data-handover]").waitFor();
      await manual(p);
      await p.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect.poll(() => reqs(p)).toBe(2);
      await B(p, `answer(1, ${status}, { ok: false })`);
      await expect(p.getByRole("alert")).toContainText("don't have access");
      expect(await p.locator("[data-executive]").count()).toBe(0);
      await p.close();
    }
    p = await open({ hold: true });
    await p.evaluate("window.__unmount()");
    await B(p, "answer(0)");
    await p.waitForTimeout(100);
    expect(errs(p)).toEqual([]);
    await p.close();
  }, 60_000);

  // ---------------------------------------------------------------- B03
  it("B03: Refresh shows a refreshing state; repeated clicks create one read; a failed refresh says so, keeps only the same context's last good data with its own timestamp, and Try again recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-read-at", "2026-11-06T10:00:00.000Z");
    await manual(p);
    await press(p, "Refresh");
    await press(p, "Refresh");
    await press(p, "Refresh");
    await expect(p.getByRole("status").first()).toContainText("Refreshing");
    expect(await reqs(p)).toBe(2);
    expect(await B(p, "maxOutstanding")).toBe(1);
    await B(p, "reject(1)");
    await expect(p.locator("[data-brief-failed]")).toContainText("Refresh failed: Couldn't reach the server.");
    await expect(p.locator("[data-brief-failed]")).toBeVisible();
    expect(await p.getByRole("alert").count()).toBe(1);
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-stale", "true");
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-read-at", "2026-11-06T10:00:00.000Z"); // the original timestamp
    await expect(p.locator("[data-executive]")).toContainText("OWNER ONLY event-a");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => reqs(p)).toBe(3);
    await B(p, `answer(2, 200, window.__brief.valid("event-a", { generatedAt: "2026-11-06T10:05:00.000Z" }))`);
    await expect(p.locator("[data-brief-failed]")).toHaveCount(0);
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-stale", "false");
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-read-at", "2026-11-06T10:05:00.000Z");
    expect(await B(p, "state.writes.length")).toBe(0);
    await p.close();
  }, 60_000);
  it("B03: a hung refresh (headers, then body) reaches a visible failure at the deadline and keeps the last good data stale; a hung first load becomes a recoverable error", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ clock: true });
    await manual(p);
    await press(p, "Refresh"); // headers never arrive
    await expect.poll(() => reqs(p)).toBe(2);
    await p.clock.runFor(10_500);
    await expect(p.locator("[data-brief-failed]")).toContainText("No answer in time.");
    await press(p, "Try again"); // headers arrive, the body never finishes
    await expect.poll(() => reqs(p)).toBe(3);
    await B(p, "headersOnly(2)");
    await p.clock.runFor(10_500);
    await expect(p.locator("[data-brief-failed]")).toContainText("No answer in time.");
    await expect(p.locator("[data-executive]")).toContainText("OWNER ONLY event-a");
    await p.close();
    const q = await open({ hold: true, clock: true });
    await q.clock.runFor(10_500);
    await expect(q.getByRole("alert")).toContainText("No answer in time.");
    await press(q, "Try again");
    await expect.poll(() => reqs(q)).toBe(2);
    await B(q, "answer(1)");
    await expect(q.locator("[data-handover]")).toBeVisible();
    await q.close();
  }, 60_000);

  // ---------------------------------------------------------------- B04
  it("B04: a 200 `{ok:true}` on first load is a recoverable error, not a crash or blank page; wrong nested types and unreadable JSON are too; Try again recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ hold: true });
    await B(p, "answer(0, 200, { ok: true })");
    await expect(p.getByRole("alert")).toContainText("wasn't in the expected form");
    await expect(p.locator("[data-brief]")).toBeVisible();
    const bodies: unknown[] = [
      `window.__brief.valid("x", { handover: { headline: 5, sections: [], takesControl: false, unknown: [] } })`,
      `window.__brief.valid("x", { handover: { headline: "h", sections: [{ title: "t", lines: [1] }], takesControl: false, unknown: [] } })`,
      `window.__brief.valid("x", { executive: { ...window.__brief.valid().executive, risks: [{ text: 1, owner: "o" }] } })`,
      `window.__brief.valid("x", { unavailable: "none" })`,
      `window.__brief.valid("x", { generatedAt: "not a date" })`,
      `window.__brief.valid("x", { recordedApprovals: [{ issueId: "i" }] })`,
      `window.__brief.valid("x", { executive: null, executiveNote: null })`,
    ];
    let n = 0;
    for (const b of [...bodies, "RAW"]) {
      await p.getByRole("button", { name: "Try again" }).click();
      n++;
      await expect.poll(() => reqs(p)).toBe(n + 1);
      if (b === "RAW") await B(p, `answerRaw(${n}, "<html>not json")`); else await B(p, `answer(${n}, 200, ${b})`);
      await expect(p.getByRole("alert")).toContainText("Couldn't read the brief");
      expect(await p.locator("[data-handover]").count()).toBe(0);
    }
    await p.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => reqs(p)).toBe(n + 2);
    await B(p, `answer(${n + 1})`);
    await expect(p.locator("[data-handover]")).toBeVisible();
    expect(errs(p)).toEqual([]);
    await p.close();
  }, 60_000);
  it("B04: a malformed refresh is an explicit failure with the same context's last good data kept stale; null optional fields are accepted and never coerced to a clean empty", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await manual(p);
    await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => reqs(p)).toBe(2);
    await B(p, "answer(1, 200, { ok: true })");
    await expect(p.locator("[data-brief-failed]")).toContainText("Refresh failed: The reply wasn't in the expected form.");
    await expect(p.locator("[data-executive]")).toContainText("OWNER ONLY event-a");
    await expect(p.locator("[data-read-at]")).toHaveAttribute("data-stale", "true");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => reqs(p)).toBe(3);
    await B(p, `answer(2, 200, window.__brief.valid("event-a", { handover: null, executive: null, executiveNote: "Not for this account", recordedApprovals: null }))`);
    await expect(p.locator("[data-handover-missing]")).toBeVisible();
    await expect(p.locator("[data-executive]")).toContainText("Not for this account");
    await expect(p.locator("[data-brief-failed]")).toHaveCount(0);
    expect(errs(p)).toEqual([]);
    await p.close();
  });

  // ---------------------------------------------------------------- B05
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) {
    for (const big of [false, true]) {
      it(`B05: every dynamic string fits at ${w}x${hgt}, ${big ? "200%" : "100%"} text, with long unbroken titles, names, forecast, finance and source messages`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ width: w, height: hgt, big, long: true });
        const m = await p.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const items = Array.from(document.querySelectorAll("[data-brief] p:not(.sr-only), [data-brief] li, [data-brief] h1, [data-brief] h2, [data-brief] h3, [data-brief] span"));
          const bad = items.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5); }).map((e) => `${e.tagName} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)} "${(e.textContent ?? "").slice(0, 25)}"`);
          const clipped = items.filter((e) => (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => (e.textContent ?? "").slice(0, 25));
          const hidden = items.filter((e) => ["hidden", "clip"].includes(getComputedStyle(e).overflowX)).length;
          const longest = Array.from(document.querySelectorAll("[data-handover] p, [data-handover] li, [data-executive] p, [data-executive] li, [data-unavailable] li")).filter((e) => (e.textContent ?? "").length > 120).map((e) => ({ t: (e.textContent ?? "").slice(0, 20), right: Math.round(e.getBoundingClientRect().right), h: Math.round(e.getBoundingClientRect().height) }));
          return { vw, scrollWidth: document.documentElement.scrollWidth, bad, clipped, hidden, longest, fs: parseFloat(getComputedStyle(document.documentElement).fontSize), count: items.length };
        });
        expect(m.fs).toBe(big ? 32 : 16);
        expect(m.count).toBeGreaterThan(15);
        expect(m.longest.length).toBeGreaterThanOrEqual(8); // headline, sections, risk, forecast, finance, approvals and source message strings are the ones measured
        expect(m.bad).toEqual([]);
        expect(m.clipped).toEqual([]);
        expect(m.hidden).toBe(0);
        expect(m.scrollWidth).toBeLessThanOrEqual(m.vw);
        await shot(p, `brief-fit-${w}x${hgt}-${big ? "200" : "100"}`);
        await p.close();
      }, 60_000);
    }
  }
});
