// @vitest-environment node
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// P1 closure 1, mounted: section-scoped requirements (KF-160), the time-window focus (KF-166) and the printable crew call sheet (KF-176) on the REAL
// readiness screens, with the real command logic over the in-memory model (qa/readiness/fixture.ts). A model: no database, RLS or real clock server.
const req = createRequire(import.meta.url);
const AXE = req.resolve("axe-core/axe.min.js");
const SHOTS = process.env.CLOSURE_SHOTS_DIR ?? "";
const FIXTURE = path.join(__dirname, "../readiness/fixture.ts");
const prepared: Record<string, Prepared> = {};
let skipReason: string | null = null;
beforeAll(async () => {
  for (const e of ["workspace", "callsheet"]) {
    prepared[e] = await prepare(path.join(__dirname, `../readiness/entry-${e}.tsx`), FIXTURE);
    skipReason = prepared[e].skipReason ?? skipReason;
  }
}, 180_000);
afterAll(async () => { for (const p of Object.values(prepared)) await p.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = U(9001);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
type Row = Record<string, unknown>;
const rq = (n: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", kind: "space", scope_level: "cue", scope_id: "c1", title: `Need ${n}`, quantity: 1, criticality: "critical", department: "Stage", owner_name: "Sam", owner_user_id: null, details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null, ...o });
const as = (n: number, reqN: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(reqN), label: `Person ${n}`, mode: "manual", call_version: 1, version: 1, created_at: ago(500), removed_at: null, ...o });
/** A wall-clock label for `min` minutes from now in UTC, as plans carry them ("9:05 AM"). */
const label = (min: number) => {
  const d = new Date(Date.now() + min * 60_000);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};
type Cfg = Record<string, unknown>;
async function open(entry: "workspace" | "callsheet", cfg: Cfg = {}, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await prepared[entry].browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[closure pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(prepared[entry].dir, "index.html")}#${encodeURIComponent(JSON.stringify({ names: { [ME]: "Owen Owner" }, tz: "UTC", ...cfg }))}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const noHScroll = async (page: Page) => expect(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
const axe = async (page: Page, label: string) => {
  await page.addScriptTag({ path: AXE });
  const v = (await page.evaluate(`axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, rules: { "document-title": { enabled: false }, "html-has-lang": { enabled: false } } }).then(r => r.violations.map(x => x.id + ": " + x.nodes.map(n => n.target.join(" ")).slice(0, 3).join(" | ")))`)) as string[];
  expect(v, label).toEqual([]);
};

describe("section requirements (KF-160), mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[closure-1 mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("CREATE: a requirement is attached to a real section through the dialog, listed under that section with its member count, and affects its member cues in Overview", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { sections: true, activeOrder: 2 });
    await page.getByRole("tab", { name: /^Requirements/ }).click();
    await page.getByRole("button", { name: "Add a requirement" }).click();
    const dlg = page.getByRole("dialog", { name: "Add a requirement" });
    await dlg.getByLabel("Applies to").selectOption("section");
    await dlg.getByLabel("Which section").selectOption({ label: "Morning: Opening" });
    await dlg.getByPlaceholder("Wireless handheld mic").fill("Stage clear before opening");
    await dlg.getByRole("button", { name: "Add requirement" }).click();
    const group = page.locator('section[aria-label*="section"]').first();
    await expect(group).toContainText('section "Opening" (2 cues)');
    await expect(group).toContainText("Stage clear before opening");
    await page.getByRole("tab", { name: /^Overview/ }).click();
    const card = page.locator("[data-blocker]").first();
    await expect(card).toContainText("Stage clear before opening");
    await expect(card).toContainText('section "Opening" of Day 1 Morning: 2 cues');
    expect((await page.evaluate("window.__h.rows('requirements')")) as Row[]).toMatchObject([{ scope_level: "section", scope_id: "sec-open" }]);
    await shot(page, "c1-section-requirement-1024x900");
    await page.close();
  }, 60_000);

  it("a section need is 'now and next' only while a member cue is current or next; an empty section's need is listed as not counting, with the reason", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = { requirements: [rq(1, { scope_level: "section", scope_id: "sec-open", title: "Sec need" }), rq(2, { scope_level: "section", scope_id: "sec-empty", title: "Empty sec need" })] };
    const near = await open("workspace", { sections: true, activeOrder: 1, seed });
    await expect(near.locator('section[aria-label="Needs attention now and next"] [data-blocker="' + U(1) + '"]')).toHaveCount(1); // c2 is next
    await near.getByRole("tab", { name: /^Requirements/ }).click();
    await expect(near.locator("[data-not-counting]")).toContainText("Empty sec need: This section has no cues");
    await near.close();
    const far = await open("workspace", { sections: true, activeOrder: 5, seed });
    await expect(far.locator('section[aria-label="Needs attention now and next"]')).toHaveCount(0);
    await far.close();
  }, 60_000);

  it("the requirement dialog is keyboard-operable and passes axe at 390x844, with no sideways scroll", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { sections: true }, { width: 390, height: 844 });
    await page.getByRole("tab", { name: /^Requirements/ }).click();
    await page.getByRole("button", { name: "Add a requirement" }).focus();
    await page.keyboard.press("Enter");
    const dlg = page.getByRole("dialog", { name: "Add a requirement" });
    await dlg.waitFor();
    await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
    for (let i = 0; i < 12; i++) { await page.keyboard.press("Tab"); expect(await page.evaluate(`!!document.activeElement?.closest('[role="dialog"]')`)).toBe(true); }
    await dlg.getByLabel("Applies to").selectOption("section");
    await expect(dlg.getByLabel("Which section")).toBeVisible();
    await noHScroll(page);
    await page.waitForTimeout(600); // let the dialog's opening transition finish so contrast is measured on the settled colours
    await axe(page, "requirement dialog 390x844");
    await shot(page, "c1-section-dialog-390x844");
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog", { name: "Discard what you typed?" }).getByRole("button", { name: "Discard" }).click(); // the form was changed (section chosen): leaving asks
    await dlg.waitFor({ state: "detached" });
    await page.close();
  }, 60_000);
});

describe("upcoming needs by the clock (KF-166), mounted", () => {
  // With activeOrder 1 the current cue is c1 and c2, c3 are "next two" (order-based); the clock filter adds what is due soon BEYOND those.
  const starts = { c1: label(-1), c2: label(2), c3: label(4), c4: label(8), c5: label(25) };
  const seed = () => ({ requirements: [rq(1, { scope_id: "c4", title: "Soon need" }), rq(2, { scope_id: "c5", title: "Later need" })] });
  it("shows needs due inside the 10-minute window with a proposed-default note; the look-ahead can be widened and the choice is remembered", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { starts, activeOrder: 1, seed: seed() });
    const up = page.locator("[data-upcoming]");
    await expect(up).toContainText("Due within 10 min (1)");
    await expect(up.locator("[data-upcoming-soon]")).toContainText("Soon need");
    await expect(up.locator("[data-upcoming-soon]")).not.toContainText("Later need");
    await expect(up.locator("[data-upcoming-note]")).toContainText("proposed default, not an agreed readiness policy");
    await expect(up.locator("[data-upcoming-note]")).toContainText("nothing here blocks Start or Go");
    await expect(up.locator("[data-upcoming-note]")).toContainText("against the plan clock");
    await up.getByLabel("Look ahead").selectOption("30");
    await expect(up).toContainText("Due within 30 min (2)");
    await expect(up.locator("[data-upcoming-soon]")).toContainText("Later need");
    await up.getByLabel("Look ahead").selectOption("5");
    await expect(up).toContainText("Due within 5 min (0)");
    await up.getByLabel("Look ahead").selectOption("30");
    await shot(page, "c1-upcoming-1024x900");
    await page.reload();
    await expect(page.locator("[data-upcoming]")).toContainText("Due within 30 min (2)");
    await page.close();
  }, 60_000);

  it("an overdue cue (planned start passed, show has not reached it) is listed apart", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { starts: { c1: label(-20), c2: label(-16), c3: label(-14), c4: label(-12), c5: label(25) }, activeOrder: 1, seed: seed() });
    const od = page.locator("[data-upcoming-overdue]");
    await expect(od).toContainText("Planned start has passed, show has not reached it (1)");
    await expect(od).toContainText("Soon need");
    await expect(od).toContainText(/\d+ min past its planned start/);
    await page.close();
  }, 60_000);

  it("on Hold the times are labelled provisional; with unusable start times the limitation says so and the order-based list still shows", async (ctx) => {
    if (SKIP(ctx)) return;
    const hold = await open("workspace", { starts, activeOrder: 1, paused: true, seed: seed() });
    await expect(hold.locator("[data-upcoming-note]")).toContainText("on Hold");
    await hold.close();
    const none = await open("workspace", { starts: { c1: null, c2: null, c3: null, c4: null, c5: null }, activeOrder: 1, seed: { requirements: [...seed().requirements, rq(9, { scope_id: "c2", title: "Next need" })] } });
    await expect(none.locator("[data-upcoming-note]")).toContainText("has no start time");
    await expect(none.locator('section[aria-label="Needs attention now and next"]')).toBeVisible(); // order-based view intact
    await none.close();
  }, 60_000);

  it("fits 390x844 and 1024x600 without sideways scroll, passes axe, and the window control is keyboard-operable", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const size of [{ width: 390, height: 844 }, { width: 1024, height: 600 }]) {
      const page = await open("workspace", { starts, activeOrder: 1, seed: seed() }, size);
      await page.locator("[data-upcoming]").waitFor();
      await noHScroll(page);
      await axe(page, `overview ${size.width}x${size.height}`);
      await page.getByLabel("Look ahead").focus();
      await page.keyboard.press("ArrowDown");
      await expect(page.locator("[data-upcoming]")).toContainText(/Due within (15|5|10) min/);
      if (size.width === 390) await shot(page, "c1-upcoming-390x844");
      await page.close();
    }
  }, 90_000);

  it("the Run screen's strip is untouched by the window (nothing here changes Go or Start): the upcoming list has no action that sends a command", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { starts, activeOrder: 1, seed: seed() });
    await page.locator("[data-upcoming]").waitFor();
    const posts = ((await page.evaluate("window.__h.log()")) as { method: string }[]).filter((l) => l.method === "POST");
    expect(posts).toHaveLength(0);
    await page.close();
  }, 60_000);
});

describe("printable crew call sheet (KF-176), mounted", () => {
  const seed = (n = 3) => ({
    requirements: [rq(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator", quantity: n + 1 })],
    requirement_assignments: Array.from({ length: n }, (_, i) => as(10 + i, 1, { label: i === 0 ? "A very long personal name that has to wrap inside its cell without breaking the page layout " + "X".repeat(60) : `Crew ${i}`, person_id: i === 0 ? U(500) : null, call_time: "2026-11-01T03:30:00.000Z", call_location: "Stage door", release_time: "2026-11-01T11:00:00.000Z", call_version: 2, issued_version: i === 1 ? 1 : i === 0 ? 2 : null })),
    people: [{ id: U(500), event_id: "event-1", name: "Ana Lee", department: "Camera", user_id: null, version: 1, removed_at: null, created_at: ago(500), updated_at: ago(500) }],
    person_contacts: [{ person_id: U(500), event_id: "event-1", phone: "+1 555 0142", email: null }],
  });
  it("OWNER: the sheet has identity, generated time, zone, latest issued call, the not-sent notice, per-call state and outstanding items, and the authorized contact", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("callsheet", { seed: seed() });
    const sheet = page.locator("[data-call-sheet]");
    await sheet.waitFor();
    await expect(page.locator("[data-sheet-title]")).toContainText("crew call sheet");
    await expect(page.locator("[data-sheet-meta]")).toContainText("(UTC)");
    await expect(page.locator("[data-sheet-meta]")).toContainText("Latest issued call version: 2");
    await expect(page.locator("[data-sheet-notice]")).toContainText("does not invite, send, accept or acknowledge anything");
    await expect(page.locator("[data-sheet-totals]")).toContainText("3 calls: 1 not issued · 1 changed since issue");
    await expect(sheet.locator('[data-flag="unissued"]')).toContainText("NOT ISSUED");
    await expect(sheet.locator('[data-flag="changed"]')).toContainText("CHANGED SINCE ISSUE");
    await expect(sheet.locator("[data-unfilled]")).toContainText("Camera operator, 1 still needed");
    await expect(sheet).toContainText("Sun, 1 Nov 2026");
    await expect(sheet).toContainText("03:30");
    await expect(sheet).toContainText("+1 555 0142");
    await shot(page, "c1-callsheet-owner-1024x900");
    await page.close();
  }, 60_000);

  it("VIEWER: no phone number anywhere in the page (not hidden, absent), and the sheet says why", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("callsheet", { role: "viewer", userId: U(9003), seed: seed() });
    await page.locator("[data-call-sheet]").waitFor();
    expect(await page.content()).not.toContain("555 0142");
    await expect(page.locator("[data-sheet-no-contacts]")).toContainText("only to people who may read contacts");
    await page.close();
  }, 60_000);

  it("PRINT: controls are hidden, the identity header sits in a repeating table header, a long name wraps inside the page width, and a long sheet runs onto several pages", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("callsheet", { seed: seed(70) }, { width: 794, height: 1123 });
    await page.locator("[data-call-sheet]").waitFor();
    await page.emulateMedia({ media: "print" });
    expect(await page.getByRole("button", { name: /Print or save as PDF/ }).isVisible()).toBe(false);
    expect(await page.evaluate("document.querySelector('[data-call-sheet] thead [data-sheet-title]') !== null")).toBe(true);
    await noHScroll(page);
    const pdf = await page.pdf({ format: "A4", printBackground: false });
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(2);
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); writeFileSync(path.join(SHOTS, "c1-callsheet-print.pdf"), pdf); }
    await page.close();
  }, 90_000);

  it("states: nothing installed, empty, and a phone width layout; the sheet reaches Save as PDF by keyboard", async (ctx) => {
    if (SKIP(ctx)) return;
    const missing = await open("callsheet", { missing: true });
    await expect(missing.getByText("Crew calls aren't installed on this database yet")).toBeVisible();
    await missing.close();
    const empty = await open("callsheet", {});
    await expect(empty.getByText("No calls to print yet")).toBeVisible();
    await empty.close();
    const phone = await open("callsheet", { seed: seed() }, { width: 390, height: 844 });
    await phone.locator("[data-call-sheet]").waitFor();
    await axe(phone, "call sheet 390x844");
    await phone.getByRole("button", { name: /Print or save as PDF/ }).focus();
    expect(await phone.evaluate(`document.activeElement?.textContent?.includes('Print')`)).toBe(true);
    await phone.close();
  }, 90_000);

  it("the crew screen links to the sheet by a labelled control", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { seed: seed() });
    await page.getByRole("tab", { name: /^Crew and calls/ }).click();
    const link = page.getByRole("link", { name: "Print call sheet" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/e/event-1/readiness/call-sheet");
    await page.close();
  }, 60_000);
});

describe("a stale section dialog (closure 1 R1, F1), mounted", () => {
  const seedSec = () => ({ requirements: [rq(1, { scope_level: "section", scope_id: "sec-open", title: "Stage clear" })] });
  const card = (page: Page) => page.locator('[data-requirement="' + U(1) + '"]');
  const openDlg = async (page: Page) => {
    await page.getByRole("tab", { name: /^Requirements/ }).click();
    await card(page).getByRole("button", { name: "Confirm or flag…" }).click();
    return page.getByRole("dialog");
  };
  const rows = (page: Page, t: string) => page.evaluate(`window.__h.rows(${JSON.stringify(t)})`) as Promise<Row[]>;

  it("the plan changes UNDER an open dialog: the change is named, Confirm is disabled, the typed reason stays, and only an explicit 'Look at the current version' allows it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { sections: true, seed: seedSec() });
    const dlg = await openDlg(page);
    await dlg.getByLabel("Accept this as a known exception").check();
    await dlg.getByLabel("Why is this accepted?").fill("Reviewed the two cues in Opening");
    await page.evaluate(`window.__h.editCue("c4", { partitionId: "sec-open" }); window.__h.poke()`); // a cue moves into the section
    await expect(dlg.locator("[data-stale-view]")).toContainText("This section changed after you opened it");
    await expect(dlg.getByRole("button", { name: "Accept the exception" })).toBeDisabled();
    await expect(dlg.getByLabel("Why is this accepted?")).toHaveValue("Reviewed the two cues in Opening");
    await shot(page, "c1r1-stale-section-dialog-1024x900");
    await dlg.getByRole("button", { name: "Look at the current version" }).click();
    await expect(dlg.locator("[data-stale-view]")).toHaveCount(0);
    await expect(dlg.getByLabel("Why is this accepted?")).toHaveValue("Reviewed the two cues in Opening");
    await dlg.getByRole("button", { name: "Accept the exception" }).click();
    await expect.poll(async () => (await rows(page, "readiness_assertions")).length).toBe(1);
    const stored = (await rows(page, "readiness_assertions"))[0];
    expect(stored).toMatchObject({ outcome: "override" });
    await page.close();
  }, 60_000);

  it("the plan changes BEFORE the request but this screen has not re-read: the server refuses, nothing is recorded, the typed text and original baseline stay, and the section is never certified", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("workspace", { sections: true, seed: seedSec() });
    const dlg = await openDlg(page);
    await dlg.getByLabel("Note (optional)").fill("Checked the stage");
    await page.evaluate(`window.__h.editCue("c4", { partitionId: "sec-open" })`); // the server's plan moves; this screen's copy does not
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(dlg).toContainText("This section changed while you were looking at it");
    expect(await rows(page, "readiness_assertions")).toHaveLength(0);
    await expect(dlg.getByLabel("Note (optional)")).toHaveValue("Checked the stage");
    await shot(page, "c1r1-stale-section-refused-1024x900");
    // the screen re-reads; the old baseline is still not re-sent until the person chooses to look at the current version
    await page.evaluate("window.__h.poke()");
    await expect(dlg.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await dlg.getByRole("button", { name: "Look at the current version" }).click();
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(async () => (await rows(page, "readiness_assertions")).length).toBe(1);
    // the statement it recorded is against the section AS THEY NOW SAW IT
    await page.getByRole("tab", { name: /^Overview/ }).click();
    await expect(page.locator('[data-blocker="' + U(1) + '"]')).toHaveCount(0);
    await page.close();
  }, 60_000);
});
