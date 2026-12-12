// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { STUBS } from "./stubs";

// Mounted tests of the ACTUAL Plan page (Add section, KF-019) in a real Chromium with REAL keystrokes.
// The app shell is stubbed and the network is replaced by a fixture that runs the real server-side section
// logic against an in-memory database (kept across page reloads). No request leaves the page; there is no
// server, database or shared demo involved. Skipped, loudly, where Chromium cannot launch (the Claude sandbox).
//   npx vitest run qa/plan-page
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.PLAN_SHOTS_DIR ?? "";
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const S1 = "venue-main~a1b2c3d4", S2 = "day-1-evening", S3 = "other-uuid-7";
const UID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "plan-page-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    logLevel: "silent",
    plugins: [
      {
        name: "alias",
        setup(b) {
          b.onResolve({ filter: /^(next\/navigation|@\/lib\/event-context|@\/lib\/store|@\/lib\/use-sessions|@\/lib\/use-control-lock|@\/components\/operator\/event-shell-header|@\/lib\/supabase\/client|server-only)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js", resolveDir: root }));
          b.onResolve({ filter: /^@fixture$/ }, () => ({ path: path.join(__dirname, "fixture.ts") }));
          b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
        },
      },
    ],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 90_000);
afterAll(async () => {
  await browser?.close();
});

type Cfg = { view?: string; live?: string | null; refetch?: "stale"; role?: "viewer" };
async function open(cfg: Cfg = {}, size = { width: 1024, height: 700 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  const full = { view: S1, live: S1, ...cfg };
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  await page.getByRole("button", { name: "Add cue" }).or(page.getByText("Welcome")).first().waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type CallInfo = { method: string; url: string; body: Record<string, unknown> | null };
const calls = (page: Page) => h<CallInfo[]>(page, "(x)=>x.calls()");
const posts = async (page: Page) => (await calls(page)).filter((c) => c.method === "POST");
const dbOf = (page: Page) => h<{ partitions: { id: string; session_id: string; label: string; sort_order: number; start_time: string | null }[] }>(page, "(x)=>x.db()");
const answer = (page: Page, i: number) => page.evaluate(`window.__h.answer(${i})`);
const dialog = (page: Page) => page.getByRole("dialog", { name: "Add section" });
async function addSection(page: Page, name: string, start = "") {
  await page.getByRole("button", { name: "Add section" }).first().click();
  await expect(dialog(page)).toBeVisible();
  await page.getByLabel("Section name").pressSequentially(name);
  if (start) await page.getByLabel("Start time (optional)").pressSequentially(start);
}
const submit = (page: Page) => dialog(page).getByRole("button", { name: "Add section" }).click();
const headings = (page: Page) => page.locator("[data-section-heading]").allTextContents();
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

describe("Add section on the real Plan page", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[plan-page mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("empty session: names the destination (viewed, not live), creates with real keystrokes, shows the empty section at once and after reload", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: S2, live: S1 });
    await expect(page.getByText("This session is empty")).toBeVisible();
    await page.getByRole("button", { name: "Add section" }).first().click();
    await expect(dialog(page)).toContainText("Day 1 • Evening");
    await expect(dialog(page)).toContainText("not the live one");
    await expect(page.getByLabel("Section name")).toBeFocused(); // focus lands where typing starts
    await page.keyboard.type("Registration desk");
    await page.keyboard.press("Enter"); // keyboard submit
    await expect.poll(async () => (await posts(page)).length).toBe(1);
    const sent = (await posts(page))[0].body!;
    expect(sent).toMatchObject({ eventId: "event-1", sessionId: S2, label: "Registration desk", startTime: "" });
    expect(String(sent.id)).toMatch(/^[0-9a-f-]{36}$/);
    await answer(page, 0);
    await expect(page.locator("[data-section-heading]")).toHaveText("Registration desk");
    await expect(page.getByText("This session is empty")).toHaveCount(0); // sections exist, so the session is not "empty"
    await expect(page.getByText("No cues in this section yet.")).toBeVisible();
    await expect(page.locator("[data-section-heading]")).toBeFocused(); // focus moved to the new section
    await expect(page.getByText("Section “Registration desk” added")).toBeVisible();
    await page.reload();
    await expect(page.locator("[data-section-heading]")).toHaveText("Registration desk"); // survives reload with zero cues
    expect((await dbOf(page)).partitions.filter((p) => p.session_id === S2)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("Add cue from the empty section preselects that section and session with the exact ids", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: S2, live: S1 });
    await addSection(page, "Registration desk");
    await submit(page);
    await answer(page, 0);
    const sectionId = (await posts(page))[0].body!.id as string;
    await page.getByRole("button", { name: "Add cue to section Registration desk" }).click();
    const form = page.getByRole("dialog", { name: "Add cue" });
    await expect(form).toBeVisible();
    await expect(form.getByRole("button", { name: /Section: Registration desk/ })).toBeVisible();
    await expect(form.getByRole("button", { name: /Session: Day 1 • Evening|Day 1 • Evening/ }).first()).toBeVisible();
    await form.getByLabel("Cue name").or(form.getByLabel("Name")).first().pressSequentially("Check-in opens");
    await form.getByRole("button", { name: /^(Add cue|Save)/ }).last().click();
    await expect.poll(async () => (await h<unknown[]>(page, "(x)=>x.programPosts()")).length).toBe(1);
    const body = (await h<Record<string, unknown>[]>(page, "(x)=>x.programPosts()"))[0];
    expect(body).toMatchObject({ sessionId: S2, partitionId: sectionId, name: "Check-in opens" });
    await page.close();
  }, 40_000);

  it("the new section is in the Add cue section picker and in bulk Move-to-section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Closing remarks", "11:30 AM");
    await submit(page);
    await answer(page, 0);
    expect((await posts(page))[0].body).toMatchObject({ label: "Closing remarks", startTime: "11:30 AM" });
    await expect(page.locator("[data-section-heading]")).toHaveText(["Opening", "Main programme", "Closing remarks"]);
    // bulk
    await page.getByRole("checkbox", { name: "Select Welcome" }).first().check();
    await page.getByRole("button", { name: "Edit fields" }).click();
    await page.getByRole("button", { name: /Field to apply/ }).click();
    await page.getByRole("option", { name: "Section" }).click();
    await page.getByRole("button", { name: /Section value/ }).click();
    await expect(page.getByRole("option", { name: "Closing remarks" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.close();
  }, 40_000);

  it("appends to existing sections without changing their ids, order or cues; unsectioned cues stay put", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const before = (await dbOf(page)).partitions;
    const rowsBefore = await page.locator('[role="rowgroup"] [data-row-id], [role="rowgroup"]').count();
    await addSection(page, "Wrap-up");
    await submit(page);
    await answer(page, 0);
    const after = (await dbOf(page)).partitions.filter((p) => p.session_id === S1);
    expect(after.slice(0, before.length)).toEqual(before); // untouched rows
    expect(after[after.length - 1]).toMatchObject({ label: "Wrap-up", sort_order: 3 });
    await expect(page.getByRole("button", { name: "Welcome", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Keynote", exact: true })).toBeVisible();
    expect(rowsBefore).toBeGreaterThan(0);
    // session with only unsectioned cues
    const p3 = await open({ view: S3 });
    await addSection(p3, "First section");
    await submit(p3);
    await answer(p3, 0);
    await expect(p3.getByRole("button", { name: "Loose cue A", exact: true })).toBeVisible();
    await expect(p3.getByRole("button", { name: "Loose cue B", exact: true })).toBeVisible();
    await expect(p3.locator("[data-section-heading]")).toHaveText("First section");
    await page.close();
    await p3.close();
  }, 40_000);

  it("validates: empty name and an ambiguous time are refused before any request, with the cursor in the field", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Add section" }).first().click();
    await submit(page);
    await expect(dialog(page).getByText("Give the section a name.")).toBeVisible();
    await expect(page.getByLabel("Section name")).toBeFocused();
    await page.getByLabel("Section name").pressSequentially("   Spaced  ");
    await page.getByLabel("Start time (optional)").pressSequentially("9:30");
    await submit(page);
    await expect(dialog(page).getByText(/AM or PM/)).toBeVisible();
    expect(await calls(page)).toHaveLength(0);
    await page.getByLabel("Start time (optional)").fill("");
    await submit(page);
    await expect.poll(async () => (await posts(page)).length).toBe(1);
    expect((await posts(page))[0].body).toMatchObject({ label: "Spaced", startTime: "" }); // trimmed; blank time = no anchor
    await page.close();
  }, 40_000);

  it("cancel with typed values asks first, keeps them on 'Keep editing', discards on 'Discard'; nothing is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Draft name");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog", { name: "Discard this section?" }));
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Section name")).toHaveValue("Draft name");
    await page.keyboard.press("Escape");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Discard" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Add section" }).first().click();
    await expect(page.getByLabel("Section name")).toHaveValue(""); // discarded for real
    expect(await calls(page)).toHaveLength(0);
    // an untouched form closes with no prompt, and focus returns to the button
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add section" }).first()).toBeFocused();
    await page.close();
  }, 40_000);

  it("rapid double click / double Enter sends exactly one request and one section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Once only");
    const btn = dialog(page).getByRole("button", { name: "Add section" });
    await btn.dblclick();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await posts(page)).length).toBeGreaterThanOrEqual(1);
    expect(await posts(page)).toHaveLength(1);
    await answer(page, 0);
    await expect(page.locator("[data-section-heading]", { hasText: "Once only" })).toHaveCount(1);
    expect((await dbOf(page)).partitions.filter((p) => p.label === "Once only")).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a lost answer after the server committed: honest unknown state, read-only check confirms, no second write", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Lost reply");
    await submit(page);
    await page.evaluate("window.__h.commitThenLose(0)");
    await expect(dialog(page).getByText("We couldn’t confirm “Lost reply”.")).toBeVisible();
    await expect(page.locator("[data-section-heading]", { hasText: "Lost reply" })).toHaveCount(0); // not claimed
    await expect(dialog(page).getByRole("button", { name: "Add section" })).toBeDisabled(); // no blind second create
    await dialog(page).getByRole("button", { name: "Check whether it exists" }).click();
    await expect.poll(async () => (await calls(page)).length).toBe(2);
    expect((await calls(page))[1]).toMatchObject({ method: "GET" });
    await answer(page, 1);
    await expect(page.locator("[data-section-heading]", { hasText: "Lost reply" })).toHaveCount(1);
    expect(await posts(page)).toHaveLength(1);
    expect((await dbOf(page)).partitions.filter((p) => p.label === "Lost reply")).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a lost request that never arrived: 'Try again' reuses the SAME id and creates exactly one section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Never arrived");
    await submit(page);
    await page.evaluate("window.__h.lose(0)");
    await dialog(page).getByRole("button", { name: "Check whether it exists" }).click();
    await expect.poll(async () => (await calls(page)).length).toBe(2);
    await answer(page, 1); // GET: not stored
    await expect(dialog(page).getByText(/found no record of it yet/)).toBeVisible();
    await dialog(page).getByRole("button", { name: /Try again/ }).click();
    await expect.poll(async () => (await posts(page)).length).toBe(2);
    const [a, b] = await posts(page);
    expect(b.body).toEqual(a.body); // same id, same content
    await answer(page, 2);
    await expect(page.locator("[data-section-heading]", { hasText: "Never arrived" })).toHaveCount(1);
    expect((await dbOf(page)).partitions.filter((p) => p.label === "Never arrived")).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("committed + lost + 'Try again': the server replays the stored row; still one section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Replayed");
    await submit(page);
    await page.evaluate("window.__h.commitThenLose(0)");
    await dialog(page).getByRole("button", { name: /Try again/ }).click();
    await expect.poll(async () => (await posts(page)).length).toBe(2);
    await answer(page, 1);
    await expect(page.getByText("Section “Replayed” is in place")).toBeVisible();
    expect((await dbOf(page)).partitions.filter((p) => p.label === "Replayed")).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("HTTP success without a valid record is not confirmation; nothing appears", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Phantom");
    await submit(page);
    await page.evaluate("window.__h.answerEmpty(0)");
    await expect(dialog(page).getByText(/not with the section we expected/)).toBeVisible();
    await expect(page.locator("[data-section-heading]", { hasText: "Phantom" })).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("closing the form while unresolved keeps the attempt visible on the page; 'Stop tracking' releases it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Unsure");
    await submit(page);
    await page.evaluate("window.__h.lose(0)");
    await dialog(page).getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByText(/couldn’t confirm the section “Unsure”/)).toBeVisible();
    await page.getByRole("button", { name: "Review" }).click();
    await dialog(page).getByRole("button", { name: "Stop tracking" }).click();
    await expect(dialog(page).getByText("We couldn’t confirm")).toHaveCount(0);
    expect(await posts(page)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a duplicate name in the same session is flagged, and can be confirmed; both keep their own ids", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "opening"); // same as existing "Opening", different case
    await submit(page);
    await answer(page, 0);
    await expect(dialog(page).getByText(/already has a section called/)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Add one with the same name anyway" }).click();
    await submit(page);
    await expect.poll(async () => (await posts(page)).length).toBe(2);
    expect((await posts(page))[1].body).toMatchObject({ allowDuplicateName: true });
    expect((await posts(page))[1].body!.id).not.toBe((await posts(page))[0].body!.id); // a new section identity
    await answer(page, 1);
    await expect(page.locator("[data-section-heading]")).toHaveText(["Opening", "Main programme", "opening"]);
    await page.close();
  }, 40_000);

  it("another operator adds a section while this form is pending: both appear, in one deterministic order", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await addSection(page, "Mine");
    await submit(page);
    await page.evaluate(`window.__h.externalCreate('${UID(500)}','${S1}','Theirs')`);
    await answer(page, 0);
    await expect(page.locator("[data-section-heading]")).toHaveText(["Opening", "Main programme", "Theirs", "Mine"]); // theirs committed first, so it has the earlier order
    const p = (await dbOf(page)).partitions.filter((x) => x.session_id === S1);
    expect(p.map((x) => x.label).sort()).toEqual(["Main programme", "Mine", "Opening", "Theirs"]);
    expect(new Set(p.map((x) => x.sort_order)).size).toBe(4); // distinct orders
    await page.reload();
    expect(await headings(page)).toEqual(["Opening", "Main programme", "Theirs", "Mine"]); // reload shows them all, ordered by sort order
    await page.close();
  }, 40_000);

  it("shows the new section even when the shared store has not delivered it yet", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ refetch: "stale" });
    await addSection(page, "Instant");
    await submit(page);
    await answer(page, 0);
    await expect(page.locator("[data-section-heading]", { hasText: "Instant" })).toHaveCount(1);
    await page.close();
  }, 40_000);

  it("does not touch the live show: only the section request is sent, the live cue and 'viewing only' stay", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: S2, live: S1 });
    await expect(page.getByText(/Viewing only/).first()).toBeVisible();
    await addSection(page, "Side room");
    await submit(page);
    await answer(page, 0);
    await expect(page.getByText(/Viewing only/).first()).toBeVisible();
    expect(await h<string[]>(page, "(x)=>x.writes()")).toEqual([]); // no other write of any kind
    expect(await calls(page)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a viewer is not offered Add section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ role: "viewer" });
    await expect(page.getByRole("button", { name: "Add section" })).toHaveCount(0);
    await page.close();
  }, 40_000);

  it("an open cue draft is never replaced by Add section", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Add cue" }).first().click();
    const form = page.getByRole("dialog", { name: "Add cue" });
    await form.getByLabel(/^(Cue name|Name)/).first().pressSequentially("Half-typed cue");
    await page.getByRole("button", { name: "Add section" }).first().click({ force: true });
    await expect(dialog(page)).toHaveCount(0);
    await expect(form.getByLabel(/^(Cue name|Name)/).first()).toHaveValue("Half-typed cue");
    await page.close();
  }, 40_000);

  for (const size of [
    { width: 390, height: 844 },
    { width: 1024, height: 600 },
  ]) {
    it(`fits ${size.width}x${size.height}: no sideways scroll, controls reachable, form inside the viewport`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open({ view: S2, live: S1 }, size);
      const noOverflow = () => page.evaluate("document.documentElement.scrollWidth <= window.innerWidth");
      expect(await noOverflow()).toBe(true);
      const btn = page.getByRole("button", { name: "Add section" }).first();
      const box = (await btn.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      await btn.click();
      await page.getByLabel("Section name").pressSequentially("Phone check");
      const d = (await dialog(page).boundingBox())!;
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.x + d.width).toBeLessThanOrEqual(size.width + 1);
      expect(d.y + d.height).toBeLessThanOrEqual(size.height + 1);
      expect(await noOverflow()).toBe(true);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `add-section-form-${size.width}x${size.height}.png`) });
      }
      await submit(page);
      await answer(page, 0);
      await expect(page.locator("[data-section-heading]")).toHaveText("Phone check");
      expect(await noOverflow()).toBe(true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `empty-section-${size.width}x${size.height}.png`) });
      await page.close();
    }, 40_000);
  }
});
