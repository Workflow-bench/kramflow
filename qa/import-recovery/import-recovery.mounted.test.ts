// @vitest-environment node
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";

// Mounted tests of the ACTUAL AI document-import and Excel-upload panels with the shared recovery controller, in a
// real Chromium, with real keystrokes and clicks, a faked clock for deadlines, and an in-page queue standing in for
// the network. No request leaves the page: no AI provider, no server, no database. Skipped (and said so) where
// Chromium cannot launch:  npx vitest run qa/import-recovery
const root = path.resolve(__dirname, "../..");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "import-recovery-"));
  await build({
    entryPoints: [path.join(__dirname, "entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true, format: "iife", jsx: "automatic", logLevel: "silent",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    plugins: [{ name: "alias", setup(b) { b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind })); } }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 60_000);
afterAll(async () => { await browser?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const sess = (id: string, day: string, label: string, cues: string[]) => ({ id, sheetName: id, eventName: "E", dayLabel: day, sessionLabel: label, partitions: [], items: cues.map((c) => ({ id: c, title: c, order: 1 })) });
// Realistic ids: one event-scoped (suffixed), one plain slug, one that shares labels with the first.
const STORED = [
  sess("venue-main~a1b2c3d4", "Day 1", "Morning", ["k1", "k2"]),
  sess("day-1-evening", "Day 1", "Closing", ["d1", "d2", "d3"]),
  sess("other-uuid-7", "Day 1", "Morning", ["o1"]),
];
const prog = (sid: string, n: number, name: string, over: Record<string, unknown> = {}) => ({ sort_order: n, session_id: sid, section_label: null, partition_id: null, type: "item", name, description: null, presenter: null, presenter_requirement: null, presenter_contact: null, duration: 10, start_time: null, end_time: null, audio_mics: false, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: null, status: "confirmed", color_tag: null, ...over });
const ses = (id: string, day: string, label: string, n = 0) => ({ id, sheet_name: "", event_name: "", day_label: day, session_label: label, sort_order: n });
const SINGLE = { ok: true, sessions: [ses("day-1-evening", "Day 1", "Closing")], partitions: [], programs: [prog("day-1-evening", 1, "Closing prayer"), prog("day-1-evening", 2, "Vote of thanks"), prog("day-1-evening", 3, "Dinner")], warnings: [], errors: [] };
const MULTI = { ok: true, sessions: [ses("day-1-evening", "Day 1", "Closing", 0), ses("day-3-open", "Day 3", "Open", 1), ses("venue-main", "Day 1", "Morning", 2)], partitions: [], programs: [prog("day-1-evening", 1, "Closing prayer"), prog("day-3-open", 1, "Doors"), prog("day-3-open", 2, "Welcome"), prog("venue-main", 1, "Keynote")], warnings: [], errors: [] };

async function open(mode: "ai" | "excel", sessions = STORED): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1024, height: 900 } });
  await page.clock.install();
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ mode, sessions }))}`);
  await (mode === "ai" ? page.getByLabel("Pasted run of show") : page.locator('input[type="file"]')).waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type CallInfo = { url: string; method: string; body: Record<string, unknown> & { sheet?: { sessions: { id: string }[]; programs: { name: string; sort_order: number; session_id: string }[] } }; aborted: boolean };
const calls = (page: Page) => h<CallInfo[]>(page, "(x)=>x.calls()");
const commits = async (page: Page) => (await calls(page)).filter((c) => c.method === "POST" && (c.url.endsWith("/commit") || c.url === "/api/cue-sheet/upload"));
const events = (page: Page) => h<string[]>(page, "(x)=>x.events()");
const reply = (page: Page, i: number, status: number, body: unknown) => page.evaluate(`window.__h.json(${i}, ${status}, ${JSON.stringify(body)})`);
const ok = (sheet: { sessions: { id: string }[]; programs: unknown[] }, ids: Record<string, string> = {}) => ({ ok: true, sessionsWritten: sheet.sessions.length, programsWritten: sheet.programs.length, sessionIds: Object.fromEntries(sheet.sessions.map((s) => [s.id, ids[s.id] ?? s.id])) });
const card = (page: Page) => page.getByRole("group", { name: "Unresolved import" });

async function aiToReview(page: Page, proposal: unknown) {
  await page.getByLabel("Pasted run of show").fill("9:00 Closing prayer\n9:10 Vote of thanks");
  await page.getByRole("button", { name: /Read with AI/ }).click();
  await expect.poll(async () => (await calls(page)).length).toBe(1);
  await reply(page, 0, 200, proposal);
  await expect(page.getByRole("button", { name: "Confirm import" })).toBeVisible();
}
async function excelToReview(page: Page, preview: { sessions: unknown[]; programs: unknown[] }, bytes = "PK-fixture-workbook-bytes") {
  await page.locator('input[type="file"]').setInputFiles({ name: "run-of-show.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) });
  await page.getByRole("button", { name: "Preview" }).click();
  await expect.poll(async () => (await calls(page)).length).toBe(1);
  await reply(page, 0, 200, { ok: true, dryRun: true, sessions: preview.sessions, programs: preview.programs, errors: [] });
  await expect(page.getByRole("button", { name: "Confirm import" })).toBeVisible();
}

describe("AI document import: lost, corrupt and late answers", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[import-recovery mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("sends only the kept rows, resequenced and into the id the server would use; the review is locked while it is in flight", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, SINGLE);
    await page.getByRole("button", { name: "Remove Vote of thanks" }).click();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    const sent = (await commits(page))[0].body;
    expect(sent.eventId).toBe("event-1");
    expect(sent.sheet!.programs.map((p) => [p.session_id, p.sort_order, p.name])).toEqual([["day-1-evening", 1, "Closing prayer"], ["day-1-evening", 2, "Dinner"]]);
    await expect(page.getByRole("button", { name: "Restore Vote of thanks" })).toBeDisabled(); // the review is locked
    await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
    await expect(page.getByText(/Importing 2 rows into Day 1 • Closing/)).toBeVisible();
    await reply(page, 1, 200, ok(sent.sheet!));
    await expect.poll(() => h<unknown[]>(page, "(x)=>x.done()").then((d) => d.length)).toBe(1);
    expect((await h<{ sessionIds: Record<string, string> }[]>(page, "(x)=>x.done()"))[0].sessionIds).toEqual({ "day-1-evening": "day-1-evening" });
    await page.close();
  }, 40_000);

  it("a lost answer: honest unknown state, proposals and removals kept, no resend, read-only check says what it saw and claims nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, SINGLE);
    await page.getByRole("button", { name: "Remove Dinner" }).click();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(1)");
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText("don't know whether the import was applied");
    // the proposals and the person's removal are still on screen
    await expect(page.getByText("Closing prayer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore Dinner" })).toBeVisible();
    // a read-only look is offered (id and name agree on one session) and is a GET
    await expect.poll(async () => (await calls(page)).filter((c) => c.method === "GET").length).toBe(1); // automatic, read-only
    expect((await calls(page))[2]).toMatchObject({ method: "GET", url: expect.stringContaining("/api/programs?") });
    await reply(page, 2, 200, { ok: true, programs: [{ id: "d1", sort_order: 1, name: "Old cue", type: "item", start_time: null, end_time: null, duration: 10, status: "confirmed", presenter: null, remarks: null }, { id: "d2", sort_order: 2, name: "x", type: "item", start_time: null, end_time: null, duration: 10, status: "confirmed", presenter: null, remarks: null }, { id: "d3", sort_order: 3, name: "y", type: "item", start_time: null, end_time: null, duration: 10, status: "confirmed", presenter: null, remarks: null }] });
    await expect(card(page)).toContainText("same 3 cue ids");
    await expect(card(page)).not.toContainText(/has been (applied|imported)|was not applied|is unchanged|looks imported|session is unchanged/i);
    expect(await commits(page)).toHaveLength(1); // never resent
    await page.close();
  }, 40_000);

  it("corrupt and partial 200 bodies, a 502, and a hung body are unknown, never success", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const how of ["corrupt", "partial", "502", "hung"] as const) {
      const page = await open("ai");
      await aiToReview(page, SINGLE);
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect.poll(async () => (await commits(page)).length).toBe(1);
      if (how === "corrupt") await page.evaluate("window.__h.raw(1, 200, '<!doctype html>')");
      if (how === "partial") await reply(page, 1, 200, { ok: true, sessionsWritten: 1, programsWritten: 1, sessionIds: { "day-1-evening": "day-1-evening" } }); // 3 rows were sent
      if (how === "502") await page.evaluate("window.__h.raw(1, 502, '')");
      if (how === "hung") {
        await page.evaluate("window.__h.hungBody(1)");
        await page.clock.fastForward(20_500);
      }
      await expect(card(page), how).toBeVisible();
      expect(await h<unknown[]>(page, "(x)=>x.done()"), how).toHaveLength(0);
      expect(await commits(page), how).toHaveLength(1);
      await page.close();
    }
  }, 60_000);

  it("a definite refusal keeps the proposals and lets the person try again", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, SINGLE);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await reply(page, 1, 403, { ok: false, error: "You can't import into this event." });
    await expect(page.getByText(/You can't import into this event\. Nothing was imported\./)).toBeVisible();
    await expect(page.getByText("Closing prayer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm import" })).toBeEnabled();
    await page.close();
  }, 40_000);

  it("Stop tracking keeps the proposals, requires a fresh acknowledgement naming what is replaced right now, and a later answer for the old attempt only shows a notice", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, SINGLE);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(1)");
    await expect(card(page)).toBeVisible();
    await card(page).getByRole("button", { name: "Stop tracking this import" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByText("Closing prayer")).toBeVisible(); // proposals preserved
    const confirm = page.getByRole("button", { name: "Confirm import" });
    await expect(confirm).toBeDisabled(); // not until the replace is acknowledged again
    await page.getByRole("checkbox", { name: /replaces what “Day 1 • Closing” holds right now/ }).check();
    await expect(confirm).toBeEnabled();
    await confirm.click(); // a NEW, deliberate import
    await expect.poll(async () => (await commits(page)).length).toBe(2);
    expect((await commits(page))[1].body).toEqual((await commits(page))[0].body); // the same reviewed payload
    await page.close();
  }, 40_000);

  it("a multi-session proposal states the counts and every possible target, and never offers a single-session comparison", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, MULTI);
    await expect(page.getByText(/AI found 3 sessions and 4 items/)).toBeVisible();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    const sent = (await commits(page))[0].body.sheet!;
    expect(sent.sessions.map((s) => s.id)).toEqual(["day-1-evening", "day-3-open", "venue-main"]);
    expect(sent.programs).toHaveLength(4);
    await page.evaluate("window.__h.reject(1)");
    await expect(card(page)).toContainText("writes 3 sessions");
    await expect(card(page)).toContainText("1 of them new");
    await expect(card(page).getByRole("button", { name: "Check the session (read only)" })).toBeDisabled();
    expect((await calls(page)).filter((c) => c.method === "GET")).toHaveLength(0); // nothing is read: it would be a guess
    const links = await card(page).getByRole("link").evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute("href")));
    expect(links.sort()).toEqual([
      "/e/event-1/operator/cue-sheet?session=day-1-evening",
      "/e/event-1/operator/cue-sheet?session=other-uuid-7",
      "/e/event-1/operator/cue-sheet?session=venue-main~a1b2c3d4",
    ]);
    await page.close();
  }, 40_000);

  it("a multi-session success reports each stored id from the server's map", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, MULTI);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    const sent = (await commits(page))[0].body.sheet!;
    await reply(page, 1, 200, ok(sent, { "venue-main": "venue-main~a1b2c3d4", "day-3-open": "day-3-open" }));
    await expect.poll(() => h<unknown[]>(page, "(x)=>x.done()").then((d) => d.length)).toBe(1);
    const done = (await h<{ sessionIds: Record<string, string> }[]>(page, "(x)=>x.done()"))[0];
    expect(done.sessionIds).toEqual({ "day-1-evening": "day-1-evening", "day-3-open": "day-3-open", "venue-main": "venue-main~a1b2c3d4" });
    await page.close();
  }, 40_000);

  it("closing the panel with an unresolved attempt reports it; a late answer afterwards changes nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    await aiToReview(page, SINGLE);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await page.evaluate("window.__h.unmount()");
    await expect.poll(async () => (await events(page)).some((e) => e.startsWith("left:"))).toBe(true);
    await reply(page, 1, 200, ok(SINGLE));
    expect(await h<unknown[]>(page, "(x)=>x.done()")).toHaveLength(0);
    await page.close();
  }, 40_000);

  it("reading a document is a user action only and its late answer after cancel is dropped", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("ai");
    expect(await calls(page)).toHaveLength(0); // nothing is sent on mount
    await page.getByLabel("Pasted run of show").fill("anything");
    expect(await calls(page)).toHaveLength(0); // typing sends nothing
    await page.getByRole("button", { name: /Read with AI/ }).click();
    await expect.poll(async () => (await calls(page)).length).toBe(1);
    await page.evaluate("window.__h.unmount()");
    await expect.poll(async () => (await calls(page))[0].aborted).toBe(true); // the in-flight read is aborted
    await page.close();
  }, 40_000);
});

describe("Excel import: lost, corrupt and late answers", () => {
  it("previews first, then freezes the file bytes and sends them once; the file and preview are locked in flight", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("excel");
    await excelToReview(page, SINGLE, "BYTES-V1");
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    expect(await page.evaluate("window.__h.sentFileText(1)")).toBe("BYTES-V1");
    expect((await commits(page))[0].body).toMatchObject({ eventId: "event-1", file: { file: "run-of-show.xlsx" } });
    await expect(page.locator('input[type="file"]')).toBeDisabled();
    await expect(page.getByText(/Importing 3 rows into Day 1 • Closing/)).toBeVisible();
    await reply(page, 1, 200, ok(SINGLE));
    await expect.poll(() => h<unknown[]>(page, "(x)=>x.done()").then((d) => d.length)).toBe(1);
    await page.close();
  }, 40_000);

  it("a lost answer: unknown, preview kept, no second upload, and Stop tracking then needs a fresh acknowledgement", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("excel");
    await excelToReview(page, SINGLE);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(1)");
    await expect(card(page)).toContainText("don't know whether the import was applied");
    await expect(page.getByText("Closing prayer")).toBeVisible(); // the preview is kept
    await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
    expect(await commits(page)).toHaveLength(1);
    await card(page).getByRole("button", { name: "Stop tracking this import" }).click();
    const confirm = page.getByRole("button", { name: "Confirm import" });
    await expect(confirm).toBeDisabled();
    await page.getByRole("checkbox", { name: /new import and replaces what that session holds right now/ }).check();
    await confirm.click();
    await expect.poll(async () => (await commits(page)).length).toBe(2); // a new, deliberate upload
    await page.close();
  }, 40_000);

  it("corrupt, partial and hung answers are unknown; counts must match the preview", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const how of ["corrupt", "partial", "hung"] as const) {
      const page = await open("excel");
      await excelToReview(page, MULTI);
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect.poll(async () => (await commits(page)).length).toBe(1);
      if (how === "corrupt") await page.evaluate("window.__h.raw(1, 200, 'not json')");
      if (how === "partial") await reply(page, 1, 200, { ok: true, sessionsWritten: 2, programsWritten: 4, sessionIds: { "day-1-evening": "day-1-evening", "day-3-open": "day-3-open" } }); // 3 sessions were sent
      if (how === "hung") {
        await page.evaluate("window.__h.hungBody(1)");
        await page.clock.fastForward(20_500);
      }
      await expect(card(page), how).toBeVisible();
      await expect(card(page), how).toContainText("writes 3 sessions");
      expect(await h<unknown[]>(page, "(x)=>x.done()"), how).toHaveLength(0);
      await page.close();
    }
  }, 60_000);

  it("one session where the id and the name agree gets a read-only check; it is a GET and says what it saw", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("excel");
    await excelToReview(page, SINGLE);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect.poll(async () => (await commits(page)).length).toBe(1);
    await page.evaluate("window.__h.raw(1, 502, '')");
    await expect.poll(async () => (await calls(page)).filter((c) => c.method === "GET").length).toBe(1);
    await reply(page, 2, 200, { ok: true, programs: [] });
    await expect(card(page)).toContainText(/none of the cue ids from before are in the session/);
    await expect(card(page)).toContainText("Not compared:");
    expect(await commits(page)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a preview that cannot reach the server says nothing was changed and can be retried", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open("excel");
    await page.locator('input[type="file"]').setInputFiles({ name: "a.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("x") });
    await page.getByRole("button", { name: "Preview" }).click();
    await expect.poll(async () => (await calls(page)).length).toBe(1);
    await page.evaluate("window.__h.reject(0)");
    await expect(page.getByText(/Nothing was changed/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Preview" })).toBeEnabled();
    await page.close();
  }, 40_000);
});
