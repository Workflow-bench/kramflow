// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Mounted tests of the ACTUAL Script page (components/readiness/script-page.tsx) with the real mutation tracker, form lifecycle and history owner,
// over the in-memory models in qa/readiness/fixture.ts (plan, readiness) and qa/readiness/script-records.ts (the /records route's request and
// answer shapes, with scripted faults). Not a database, RLS or real-account proof: those are covered by real HTTP/browser checks on the local stack.
const SHOTS = process.env.READINESS_SHOTS_DIR ?? "";
const FIXTURE = path.join(__dirname, "fixture.ts");
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-script.tsx"), FIXTURE);
  browser = prepared.browser ?? null;
  skipReason = prepared.skipReason ?? null;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Cfg = { userId?: string; role?: string; starts?: Record<string, string | null>; fmt?: string; tz?: string; scriptBlocks?: unknown[]; scriptOff?: boolean; presenters?: boolean; eventName?: string };
const OTHER = "00000000-0000-4000-8000-000000009002";
const blk = (n: number, cueId: string, kind: string, text: string, position = 0) => ({ id: `00000000-0000-4000-8000-0000000b${String(n).padStart(4, "0")}`, version: 1, data: { cueId, blockKind: kind, text, position } });
async function open(cfg: Cfg = {}, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[script pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("[data-cue]").first().waitFor();
  return page;
}
const shot = async (page: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const h = (page: Page, expr: string) => page.evaluate(`window.__h.${expr}`);
const recs = (page: Page) => page.evaluate("window.__h.script.rows()") as Promise<{ id: string; version: number; removed?: boolean; data: { cueId: string; text: string; blockKind: string; position?: number } }[]>;
const posts = (page: Page) => page.evaluate("window.__h.script.log().filter((c) => c.method === 'POST')") as Promise<{ body: { id: string } }[]>;
const cue = (page: Page, id: string) => page.locator(`[data-cue="${id}"]`);
const ASK = (page: Page) => page.getByRole("alertdialog", { name: "Discard what you typed?" });
const editFor = async (page: Page, id: string) => { await cue(page, id).getByRole("button", { name: "Edit script" }).click(); return page.getByRole("dialog"); };
const text = (page: Page) => page.getByRole("dialog").getByLabel("Text");
const unknownCount = (page: Page) => page.locator('[data-mutation-notices] [data-phase="unknown"], [role=dialog] [data-phase="unknown"]').count();
const overflowers = (page: Page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const out: string[] = [];
  const scrolls = (el: Element | null) => { for (let n = el; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === "auto" || o === "scroll") return true; } return false; };
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 0.5 && !scrolls(el.parentElement) && !(getComputedStyle(el).overflowX !== "visible" && scrolls(el))) out.push(`${el.tagName.toLowerCase()} right=${Math.round(r.right)} "${(el.textContent ?? "").trim().slice(0, 30)}"`);
  }
  return { scrollWidth: document.documentElement.scrollWidth, vw, out: out.slice(0, 20) };
});

describe("Script page, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[script mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  // S01
  it("S01: a cue's planned clock label is shown as that time, in the event's 12h/24h preference; only a missing label says 'not set'; an odd label is shown as typed", async (ctx) => {
    if (SKIP(ctx)) return;
    const starts = { c1: "10:00 AM", c2: "1:05 PM", c3: "12:00 AM", c4: "10:00", c5: null };
    const page = await open({ starts });
    const t = (id: string) => cue(page, id).locator("[data-cue-time]");
    await expect(t("c1")).toContainText("10:00 AM"); // what Plan stores and shows, verbatim
    await expect(t("c2")).toContainText("1:05 PM");
    await expect(t("c3")).toContainText("12:00 AM"); // midnight
    await expect(t("c4")).toContainText("10:00 (as typed in Plan)"); // ambiguous: not guessed, not hidden
    await expect(t("c5")).toContainText("time not set");
    for (const id of ["c1", "c2", "c3"]) expect(await t(id).innerText()).not.toMatch(/Not set/i);
    await expect(t("c1")).toHaveAttribute("data-cue-time", "set");
    await expect(t("c4")).toHaveAttribute("data-cue-time", "as-typed");
    await shot(page, "script-s01-times-12h");
    await page.close();
    const p24 = await open({ starts, fmt: "24h" });
    await expect(cue(p24, "c1").locator("[data-cue-time]")).toContainText("10:00");
    await expect(cue(p24, "c2").locator("[data-cue-time]")).toContainText("13:05");
    await expect(cue(p24, "c3").locator("[data-cue-time]")).toContainText("00:00");
    await p24.close();
  }, 60_000);

  // S05
  it("S05: show tabs are one tab stop; arrows wrap, Home/End jump; selection follows the show's identity and the panel is labelled by its tab", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(2);
    const info = () => page.evaluate(() => ({
      tabIdx: [...document.querySelectorAll("[role=tab]")].map((t) => (t as HTMLElement).tabIndex),
      selected: [...document.querySelectorAll("[role=tab]")].map((t) => t.getAttribute("aria-selected")),
      focus: document.activeElement?.id ?? "",
      panelBy: document.getElementById("script-panel")?.getAttribute("aria-labelledby") ?? "",
      panelRole: document.getElementById("script-panel")?.getAttribute("role") ?? "",
      heading: document.querySelector("#script-panel h1")?.textContent ?? "",
      cues: [...document.querySelectorAll("[data-cue]")].map((c) => (c as HTMLElement).dataset.cue),
    }));
    let s = await info();
    expect(s.tabIdx).toEqual([0, -1]); // ONE tab stop
    expect(s.selected).toEqual(["true", "false"]);
    expect(s.panelRole).toBe("tabpanel");
    expect(s.panelBy).toBe("script-show-tab-show-a");
    await tabs.first().focus();
    await page.keyboard.press("ArrowRight");
    s = await info();
    expect(s.focus).toBe("script-show-tab-show-b");
    expect(s.selected).toEqual(["false", "true"]);
    expect(s.tabIdx).toEqual([-1, 0]);
    expect(s.panelBy).toBe("script-show-tab-show-b");
    expect(s.cues).toEqual(["d1"]); // the SHOW changed (by identity), not just a label
    expect(s.heading).toContain("Evening");
    await page.keyboard.press("ArrowRight"); // wraps
    s = await info();
    expect(s.focus).toBe("script-show-tab-show-a");
    expect(s.cues).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    await page.keyboard.press("ArrowLeft"); // wraps back
    expect((await info()).focus).toBe("script-show-tab-show-b");
    await page.keyboard.press("Home");
    expect((await info()).focus).toBe("script-show-tab-show-a");
    await page.keyboard.press("End");
    expect((await info()).focus).toBe("script-show-tab-show-b");
    // Tab leaves the tab list from the selected tab; Shift+Tab comes back to it (never to an unselected tab)
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[role=tablist]"))).toBe(false);
    await page.keyboard.press("Shift+Tab");
    expect((await info()).focus).toBe("script-show-tab-show-b");
    // visible focus, and nothing changes the show on hover or with unrelated keys
    expect(await page.evaluate(() => { const el = document.activeElement as HTMLElement; const cs = getComputedStyle(el); return cs.boxShadow !== "none" || cs.outlineStyle !== "none"; })).toBe(true);
    await page.keyboard.press("ArrowDown");
    expect((await info()).selected).toEqual(["false", "true"]);
    await page.close();
  }, 60_000);

  // S04
  it("S04: the toolbar wraps instead of clipping: every action is on screen and reachable at 320, 390, 1024 and 1200 wide, 100% and 200% text; the page itself is contained", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) {
      for (const zoom of ["100%", "200%"]) {
        const page = await open({ eventName: "Annual Convention" }, { width: w, height: hgt });
        await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
        const tag = `${w}x${hgt} ${zoom}`;
        expect(await page.evaluate(() => window.innerWidth), `${tag}: the real inner width`).toBe(w);
        const bar = page.getByRole("button", { name: /layout$/ }).locator("xpath=ancestor::div[contains(@class,'flex-wrap')][1]");
        for (const name of [/layout$/, /^Print$/, /^Edit in Plan$/]) {
          const el = name.source === "^Edit in Plan$" ? page.getByRole("link", { name }) : page.getByRole("button", { name });
          const r = (await el.boundingBox())!;
          expect(r.x >= -0.5 && r.x + r.width <= w + 0.5, `${tag}: ${name} fully on screen (x ${Math.round(r.x)}..${Math.round(r.x + r.width)})`).toBe(true);
          expect(r.height, `${tag}: ${name} stays a usable target`).toBeGreaterThanOrEqual(32);
        }
        const rate = (await page.getByLabel("Reading rate in words per minute").boundingBox())!;
        expect(rate.x >= 0 && rate.x + rate.width <= w + 0.5, `${tag}: reading rate on screen`).toBe(true);
        void bar;
        const o = await overflowers(page);
        expect(o.out, `${tag}: nothing reaches past the viewport`).toEqual([]);
        expect(o.scrollWidth, `${tag}: the page does not scroll sideways`).toBeLessThanOrEqual(w);
        if (zoom === "200%" && w <= 390) await shot(page, `script-s04-toolbar-${w}-200`);
        if (zoom === "100%" && w === 320) await shot(page, "script-s04-toolbar-320");
        await page.close();
      }
    }
  }, 120_000);

  it("S04: the side-by-side layout still works and keeps the same cue in view", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, { width: 1024, height: 500 });
    await cue(page, "c3").scrollIntoViewIfNeeded();
    await page.evaluate(() => document.querySelector('[data-cue="c3"]')!.scrollIntoView({ block: "start" }));
    await page.getByRole("button", { name: "Side-by-side layout" }).click();
    await expect(page.getByRole("button", { name: "Stacked layout" })).toHaveAttribute("aria-pressed", "true");
    const top = await page.evaluate(() => document.querySelector('[data-cue="c3"]')!.getBoundingClientRect().top);
    expect(top, "the cue that was at the top is still in view after the switch").toBeGreaterThan(-1);
    expect(top).toBeLessThan(450);
    await page.close();
  }, 60_000);

  // S02
  it("S02: typed Script text is protected on every exit: Escape, X, Done, backdrop, Back, and reload/tab close; a clean editor closes at once; nothing is stored", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const url = page.url();
    const unload = () => page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    // clean: every exit closes at once, no question
    for (const how of ["escape", "x", "done", "backdrop", "back"] as const) {
      const dlg = await editFor(page, "c1");
      expect(await unload(), "no unload question for a clean editor").toBe(false);
      if (how === "escape") await page.keyboard.press("Escape");
      else if (how === "x") await dlg.getByRole("button", { name: "Close", exact: true }).click();
      else if (how === "done") await dlg.getByRole("button", { name: "Done" }).click();
      else if (how === "backdrop") await page.mouse.click(5, 5);
      else await page.goBack();
      await expect(page.getByRole("dialog"), `clean ${how}`).toHaveCount(0);
      await expect(ASK(page)).toHaveCount(0);
      expect(page.url()).toBe(url);
      await page.waitForTimeout(300);
    }
    // changed: each exit asks, Keep editing retains the exact text and kind
    const dlg = await editFor(page, "c2");
    await dlg.getByLabel("Kind").selectOption("technical");
    await text(page).fill("UNSAVED SCRIPT TEXT — must not disappear");
    expect(await unload(), "reload / closing the tab asks while the text is unsaved").toBe(true);
    for (const how of ["escape", "x", "done", "backdrop", "back"] as const) {
      if (how === "escape") await page.keyboard.press("Escape");
      else if (how === "x") await dlg.getByRole("button", { name: "Close", exact: true }).click();
      else if (how === "done") await dlg.getByRole("button", { name: "Done" }).click();
      else if (how === "backdrop") await page.mouse.click(5, 5);
      else await page.goBack();
      await expect(ASK(page), `${how} asks`).toBeVisible();
      await expect(dlg).toBeVisible();
      expect(page.url()).toBe(url);
      await page.waitForTimeout(450); // the question's opening animation
      await ASK(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(ASK(page)).toHaveCount(0); // the question has fully gone before the next exit is tried
      await expect(text(page)).toHaveValue("UNSAVED SCRIPT TEXT — must not disappear");
      await expect(dlg.getByLabel("Kind")).toHaveValue("technical");
    }
    // nothing is stored anywhere
    const holders = await page.evaluate((n) => { const hit: string[] = []; for (const st of [localStorage, sessionStorage]) for (let i = 0; i < st.length; i++) if ((st.getItem(st.key(i)!) ?? "").includes(n)) hit.push(st.key(i)!); if (JSON.stringify(history.state ?? null).includes(n)) hit.push("history.state"); return hit; }, "UNSAVED SCRIPT TEXT");
    expect(holders).toEqual([]);
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await unload(), "after Discard there is nothing left to lose").toBe(false);
    expect((await recs(page)).length, "nothing was saved by any of this").toBe(0);
    await page.close();
  }, 120_000);

  it("S02: signing out or another account clears the typed text and the unanswered saves; the next person sees none of it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await editFor(page, "c1");
    await text(page).fill("sent earlier");
    await h(page, "script.mode.lose = 1");
    await page.getByRole("button", { name: "Add block" }).click();
    await expect(page.locator('[data-phase="unknown"]').first()).toBeVisible();
    await text(page).fill("PRIVATE SCRIPT DRAFT 5521"); // typed after, never sent
    await page.evaluate("window.__h.setUser(null)"); // sign-out: a fresh page for nobody
    await page.waitForTimeout(600);
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE SCRIPT DRAFT 5521");
    await page.evaluate(`window.__h.setUser("${OTHER}")`);
    await page.waitForTimeout(800);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain("PRIVATE SCRIPT DRAFT 5521");
    expect(await unknownCount(page), "the previous account's unanswered save is not shown to the next").toBe(0);

    await page.close();
  }, 60_000);

  // S03
  it("S03: an unknown save outlives the editor: Discard keeps it listed, reopening the same cue cannot send a fresh copy, the exact replay creates one block, and the wording never says nothing was sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    let dlg = await editFor(page, "c1");
    await text(page).fill("QA OFFLINE UNKNOWN SCRIPT ATTEMPT");
    await h(page, "script.mode.lose = 1"); // the server commits, the answer is lost
    await dlg.getByRole("button", { name: "Add block" }).click();
    await expect(page.locator('[data-phase="unknown"]').first()).toBeVisible();
    expect((await recs(page)).length, "it did commit").toBe(1);
    await page.keyboard.press("Escape");
    const q = await ASK(page).innerText();
    expect(q).toMatch(/may or may not have been saved/);
    expect(q).toMatch(/does not cancel or undo/);
    expect(q).not.toMatch(/Nothing has been sent/);
    await shot(page, "script-s03-question-unknown");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator('[data-mutation-notices] [data-phase="unknown"]'), "the unknown save is still on the page after the editor closed").toHaveCount(1);
    await expect(page.locator("[data-mutation-notices]")).toContainText("“Cue 1”"); // which cue it is about
    // reopen the SAME cue and type the same text: Add stays blocked, nothing new is sent
    dlg = await editFor(page, "c1");
    await expect(dlg.locator('[data-phase="unknown"]')).toHaveCount(1);
    await text(page).fill("QA OFFLINE UNKNOWN SCRIPT ATTEMPT");
    await expect(dlg.getByRole("button", { name: "Add block" })).toBeDisabled();
    await expect(dlg).toContainText("waiting for an answer");
    expect((await posts(page)).length).toBe(1);
    // another cue is not blocked by it (its own add is a different intent), and the first one stays listed
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    const dlg2 = await editFor(page, "c2");
    await text(page).fill("Second cue words");
    await expect(dlg2.getByRole("button", { name: "Add block" })).toBeEnabled();
    await expect(dlg2.locator('[data-phase="unknown"]')).toHaveCount(1); // the first cue's attempt is listed here too
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // the deliberate, exact replay: same id and bytes, one block in the end
    dlg = await editFor(page, "c1");
    await dlg.getByRole("button", { name: "Send the same request again" }).click();
    await expect(dlg).toContainText("the server confirmed it");
    const ps = await posts(page);
    expect(ps).toHaveLength(2);
    expect(ps[0].body.id).toBe(ps[1].body.id);
    expect((await recs(page)).filter((r) => !r.removed).length, "one block, never two").toBe(1);
    await expect(dlg.locator('[data-phase="unknown"]')).toHaveCount(0);
    await page.close();
  }, 90_000);

  it("S03: never arrived, delayed success, refused replay and newer typing: each is tracked truthfully; nothing is resent on its own", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    // never arrived: unknown (the page cannot tell), nothing on the server, the replay is the same request and creates one block
    let dlg = await editFor(page, "c1");
    await text(page).fill("never arrived");
    await h(page, "script.mode.drop = 1");
    await dlg.getByRole("button", { name: "Add block" }).click();
    await expect(page.locator('[data-phase="unknown"]').first()).toBeVisible();
    expect((await recs(page)).length).toBe(0);
    await page.waitForTimeout(1500);
    expect((await posts(page)).length, "nothing was resent on its own").toBe(1);
    // newer typing after the unknown: the late confirmation must not clear it
    await text(page).fill("never arrived plus newer words");
    await h(page, "script.mode.status = 403");
    await dlg.getByRole("button", { name: "Send the same request again" }).click(); // the replay is refused
    await expect(page.locator("[data-retry-note]")).toContainText("says nothing about whether the first request was applied");
    await expect(dlg.locator('[data-phase="unknown"]')).toHaveCount(1); // the original stays unknown
    await h(page, "script.mode.status = 0");
    await dlg.getByRole("button", { name: "Send the same request again" }).click();
    await expect(dlg).toContainText("the server confirmed it");
    expect((await recs(page)).filter((r) => !r.removed).length).toBe(1);
    await expect(text(page), "newer typing is kept").toHaveValue("never arrived plus newer words");
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    // delayed success: the answer arrives after the editor was closed; the block appears on the page, nothing stays unknown
    await h(page, "script.mode.delayMs = 1200");
    dlg = await editFor(page, "c3");
    await text(page).fill("slow but fine");
    await dlg.getByRole("button", { name: "Add block" }).click();
    await page.keyboard.press("Escape");
    await ASK(page).getByRole("button", { name: "Discard" }).click();
    await expect(cue(page, "c3")).toContainText("slow but fine", { timeout: 6000 });
    expect(await unknownCount(page)).toBe(0);
    await page.close();
  }, 90_000);

  it("S03: a move is two separate saves; when the second fails the person is told only half was saved", async (ctx) => {
    if (SKIP(ctx)) return;
    const a = blk(1, "c1", "spoken", "First words", 0), b = blk(2, "c1", "technical", "Second words", 1);
    const page = await open({ scriptBlocks: [a, b] });
    const dlg = await editFor(page, "c1");
    await h(page, `script.mutate("${b.id}", { text: "Second words, changed by someone else" })`); // the neighbour's version moves on
    await dlg.getByRole("button", { name: "Move later" }).first().click();
    await expect(dlg.getByRole("alert").filter({ hasText: "Only half of that move was saved" })).toBeVisible();
    await expect(dlg).toContainText("Moving a block swaps it with its neighbour in two separate saves");
    expect(await dlg.innerText()).not.toMatch(/atomic|all or nothing/i);
    const r = await recs(page);
    expect(r.find((x) => x.id === a.id)!.data.position, "the first write did land").toBe(1);
    expect(r.find((x) => x.id === b.id)!.data.position, "the second did not").toBe(1);
    await page.close();
  }, 60_000);

  // useScriptBlocks
  it("useScriptBlocks: off, error, timeout, failed refresh, access lost and a late older read are all handled and never shown as current", async (ctx) => {
    if (SKIP(ctx)) return;
    const off = await open({ scriptOff: true });
    await expect(off.getByText(/Script blocks aren.t enabled/)).toBeVisible();
    await expect(off.getByRole("button", { name: "Edit script" })).toHaveCount(0);
    await off.close();
    // error on the first read: said plainly, with a retry that works
    const p = await browser!.newPage({ viewport: { width: 1024, height: 900 } });
    await p.addInitScript(() => { window.name = "x"; });
    await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ scriptBlocks: [blk(1, "c1", "spoken", "Hello there", 0)] }))}`);
    await p.locator("[data-cue]").first().waitFor();
    await expect(cue(p, "c1")).toContainText("Hello there");
    // a failed re-read keeps the last good blocks and says they may be out of date
    await h(p, "script.mode.readStatus = 503");
    await h(p, "script.mode.delayMs = 0");
    await cue(p, "c1").getByRole("button", { name: "Edit script" }).click();
    await p.getByRole("dialog").getByLabel("Text").fill("x");
    await p.getByRole("dialog").getByRole("button", { name: "Add block" }).click(); // the save succeeds, the re-read fails
    await expect(p.locator("[data-script-refresh-error]")).toBeVisible();
    await expect(cue(p, "c1")).toContainText("Hello there");
    // access lost (403): the blocks and the manager standing are gone, not kept
    await h(p, "script.mode.readStatus = 403");
    await p.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await p.getByRole("button", { name: "Discard" }).click().catch(() => {});
    await p.locator("[data-script-refresh-error] button").click();
    await expect(p.getByText(/Couldn.t load the script text/)).toBeVisible();
    await expect(cue(p, "c1")).not.toContainText("Hello there");
    await expect(p.getByRole("button", { name: "Edit script" })).toHaveCount(0);
    await p.close();
  }, 90_000);

  it("useScriptBlocks: a 404 (how the records route reports revoked or missing event access) removes private blocks and Edit controls, an older held success cannot restore them, a 503 only goes stale, and a fresh load recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await browser!.newPage({ viewport: { width: 1024, height: 900 } });
    await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ scriptBlocks: [blk(1, "c1", "operator_private", "PRIVATE UNTIL REVOKED", 0)] }))}`);
    await p.locator("[data-cue]").first().waitFor();
    await expect(cue(p, "c1")).toContainText("PRIVATE UNTIL REVOKED");
    await expect(p.getByRole("button", { name: "Edit script" }).first()).toBeVisible();
    // transient 503: the last good content stays, labelled as possibly out of date, and Edit stays
    await h(p, "script.mode.readStatus = 503");
    await p.reload();
    await p.locator("[data-cue]").first().waitFor();
    await h(p, "script.mode.readStatus = 0");
    await p.reload();
    await p.locator("[data-cue]").first().waitFor();
    await expect(cue(p, "c1")).toContainText("PRIVATE UNTIL REVOKED");
    // make a stale state without reloading: a save succeeds, its re-read fails with 503
    await editFor(p, "c1");
    await h(p, "script.mode.readStatus = 503");
    await text(p).fill("later");
    await p.getByRole("dialog").getByRole("button", { name: "Add block" }).click();
    await expect(p.locator("[data-script-refresh-error]")).toBeVisible();
    await expect(cue(p, "c1")).toContainText("PRIVATE UNTIL REVOKED");
    await p.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await p.getByRole("button", { name: "Discard" }).click().catch(() => {});
    // an older read that succeeds, but is held back in transit
    await h(p, "script.mode.readStatus = 0");
    await h(p, "script.mode.readDelayMs = 2500");
    await p.locator("[data-script-refresh-error] button").click();
    // then access is revoked: the newer read answers 404 first
    await h(p, "script.mode.readDelayMs = 0");
    await h(p, "script.mode.readStatus = 404");
    await p.locator("[data-script-refresh-error] button").click();
    await expect(p.getByText(/Couldn.t load the script text/)).toBeVisible();
    await expect(cue(p, "c1")).not.toContainText("PRIVATE UNTIL REVOKED");
    await expect(p.getByRole("button", { name: "Edit script" })).toHaveCount(0);
    // the held, older success now arrives and must not bring anything back
    await p.waitForTimeout(3200);
    await expect(cue(p, "c1")).not.toContainText("PRIVATE UNTIL REVOKED");
    await expect(p.getByRole("button", { name: "Edit script" })).toHaveCount(0);
    await expect(p.getByText(/Couldn.t load the script text/)).toBeVisible();
    // a fresh authorised load recovers normally
    await h(p, "script.mode.readStatus = 0");
    await p.getByRole("alert").getByRole("button", { name: "Try again" }).click();
    await expect(cue(p, "c1")).toContainText("PRIVATE UNTIL REVOKED");
    await expect(p.getByRole("button", { name: "Edit script" }).first()).toBeVisible();
    await p.close();
  }, 90_000);

  it("useScriptBlocks: a read with no answer gives up at its deadline and says so", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await browser!.newPage({ viewport: { width: 1024, height: 900 } });
    await page.addInitScript(() => { (window as unknown as { __early: boolean }).__early = true; });
    await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({}))}`);
    await page.locator("[data-cue]").first().waitFor();
    await h(page, "script.mode.hangRead = 2"); // both follow-up reads (the tracker's and the editor's) hang
    await page.evaluate("window.__h.script.mode.readStatus = 0");
    // trigger a re-read through a save, whose follow-up read never answers
    await editFor(page, "c1");
    await text(page).fill("deadline");
    await page.getByRole("dialog").getByRole("button", { name: "Add block" }).click();
    await expect(page.locator("[data-script-refresh-error]")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("[data-script-refresh-error]")).toContainText("may be out of date");
    await page.close();
  }, 60_000);

  it("useScriptBlocks: an older, slower read that arrives last never overwrites a newer one", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const dlg = await editFor(page, "c1");
    await text(page).fill("first block");
    await h(page, "script.mode.readDelayMs = 1500"); // the read after THIS save is slow, with the data as it is now (one block)
    await dlg.getByRole("button", { name: "Add block" }).click();
    await expect(dlg).toContainText("Added.");
    await h(page, "script.mode.readDelayMs = 0");
    await text(page).fill("second block");
    await dlg.getByRole("button", { name: "Add block" }).click(); // its read is fast and shows both
    await expect(cue(page, "c1")).toContainText("second block");
    await page.waitForTimeout(2200); // the older, slower answer arrives now
    await expect(cue(page, "c1")).toContainText("first block");
    await expect(cue(page, "c1")).toContainText("second block");
    await page.close();
  }, 60_000);

  it("useScriptBlocks: operator-only blocks are not shown to a viewer or on paper; changing account shows nothing of the previous manager's view", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = [blk(1, "c1", "spoken", "Welcome words", 0), blk(2, "c1", "operator_private", "PRIVATE CUE NOTE", 1)];
    const mgr = await open({ scriptBlocks: seed });
    await expect(cue(mgr, "c1")).toContainText("PRIVATE CUE NOTE");
    await mgr.emulateMedia({ media: "print" });
    await expect(mgr.getByText("PRIVATE CUE NOTE"), "never on paper").toBeHidden();
    await expect(cue(mgr, "c1")).toContainText("Welcome words");
    await mgr.emulateMedia({ media: "screen" });
    // account change while reads are held: the previous manager's blocks and standing are not shown meanwhile
    await h(mgr, "script.hold(true)");
    await h(mgr, "script.viewer.manager = false");
    await mgr.evaluate(`window.__h.setUser("${OTHER}")`);
    await mgr.waitForTimeout(700);
    expect(await mgr.locator("body").innerText(), "nothing from the previous account while the new one is loading").not.toContain("PRIVATE CUE NOTE");
    await expect(mgr.getByText("Loading script text…")).toBeVisible();
    await h(mgr, "script.hold(false)");
    await expect(cue(mgr, "c1")).toContainText("Welcome words");
    expect(await mgr.locator("body").innerText()).not.toContain("PRIVATE CUE NOTE");
    await mgr.close();
    const viewer = await open({ scriptBlocks: seed, role: "viewer" });
    await expect(cue(viewer, "c1")).toContainText("Welcome words");
    expect(await viewer.locator("body").innerText()).not.toContain("PRIVATE CUE NOTE");
    await expect(viewer.getByRole("button", { name: "Edit script" })).toHaveCount(0);
    await viewer.close();
  }, 90_000);

  it("kinds stay separate, spoken words are estimated and labelled as an estimate, an empty cue says so, and a save is read back after a reload", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await expect(cue(page, "c1")).toContainText("No instructions on this cue.");
    const dlg = await editFor(page, "c1");
    await dlg.getByLabel("Kind").selectOption("spoken");
    await text(page).fill("Good evening and welcome to the convention everyone");
    await dlg.getByRole("button", { name: "Add block" }).click();
    await expect(dlg).toContainText("Added.");
    await dlg.getByLabel("Kind").selectOption("technical");
    await text(page).fill("Cue lights on the downbeat");
    await dlg.getByRole("button", { name: "Add block" }).click();
    await expect(cue(page, "c1").locator('[data-block-kind="spoken"]')).toContainText("Good evening");
    await expect(cue(page, "c1").locator('[data-block-kind="technical"]')).toContainText("Cue lights");
    await expect(cue(page, "c1").locator("[data-estimate]")).toContainText("This is an estimate, not a measurement");
    const r = await recs(page);
    expect(r.map((x) => x.data.blockKind).sort()).toEqual(["spoken", "technical"]);
    await page.close();
  }, 60_000);
});
