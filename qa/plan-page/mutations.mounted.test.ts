// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { STUBS } from "./stubs";

// Mounted tests of the ACTUAL Plan page (R1 correction F4/F2: duplicate, cancel / reinstate, archive, and the cue conflict UI) in a real Chromium with REAL keystrokes.
// The app shell is stubbed and the network is replaced by a fixture that runs the real server-side section
// logic against an in-memory database (kept across page reloads). No request leaves the page; there is no
// server, database or shared demo involved. Skipped, loudly, where Chromium cannot launch (the Claude sandbox).
//   npx vitest run qa/plan-page/mutations
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.PLAN_SHOTS_DIR ?? "";
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const S1 = "venue-main~a1b2c3d4";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "plan-mut-"));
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
          b.onResolve({ filter: /^(next\/navigation|@\/lib\/event-context|@\/lib\/store|@\/lib\/use-sessions|@\/lib\/use-control-lock|@\/components\/operator\/event-shell-header|@\/lib\/supabase\/client|\.\/supabase\/client|server-only)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[/supabase\/client$/.test(a.path) ? "@/lib/supabase/client" : a.path], loader: "js", resolveDir: root }));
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


type Cfg = { view?: string; live?: string | null };
async function open(cfg: Cfg = {}, size = { width: 1024, height: 700 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  await page.clock.install(); // time still flows; fastForward jumps past the 15 s mutation deadline
  const full = { view: S1, live: null, ...cfg };
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  await page.getByRole("button", { name: "Add cue" }).first().waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type M = { method: string; url: string; body: Record<string, unknown> | null };
const mcalls = (page: Page) => h<M[]>(page, "(x)=>x.mcalls()");
const hcall = (page: Page, code: string) => page.evaluate(`(()=>{const h=window.__h;${code}})()`);
const notices = (page: Page) => page.locator("[data-mutation-notices]");
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const shot = async (page: Page, name: string) => {
  if (SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
};
async function menuFor(page: Page, cue: string, item: string) {
  await page.getByRole("button", { name: `Actions for ${cue}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
const settle = async (page: Page, field: ReturnType<Page["getByLabel"]>) => {
  await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
  await field.click();
};

describe("new Plan mutations on the real Plan page", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[plan-page mutation tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("DUPLICATE, applied but the reply is lost: honest unknown (never 'nothing changed'), no automatic resend, a repeat press is blocked, the check reports what it sees, stop tracking warns", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await menuFor(page, "Keynote", "Duplicate cue");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    expect((await mcalls(page))[0]).toMatchObject({ method: "POST", url: "/api/programs/c3/duplicate", body: { eventId: "event-1" } });
    await menuFor(page, "Keynote", "Duplicate cue"); // rapid second press while the first is still pending
    await expect(page.getByText("That is already being sent.")).toBeVisible();
    expect(await mcalls(page)).toHaveLength(1);
    await hcall(page, "h.mApplyDuplicateThenLose(0,'c3')"); // the server made the copy; the answer never arrives
    const box = notices(page);
    await expect(box).toContainText("The connection dropped before the server answered");
    await expect(box).not.toContainText(/nothing was changed/i);
    await expect(page.getByText("Copied")).toHaveCount(0);
    await expect(box).toContainText("Nothing is sent again automatically");
    await box.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(box).toContainText("There is now 1 cue named “Keynote (copy)” (0 before you pressed Duplicate).");
    await menuFor(page, "Keynote", "Duplicate cue"); // still unresolved: blocked, nothing sent
    await expect(page.getByText(/no confirmed outcome yet/)).toBeVisible();
    expect(await mcalls(page)).toHaveLength(1);
    await expect(box).toContainText("there is already an extra copy");
    await shot(page, "r1-duplicate-unknown-1024x700");
    await box.getByRole("button", { name: "Stop tracking" }).click();
    await expect(box).toHaveCount(0);
    await page.close();
  }, 60_000);

  it("DUPLICATE never arrived, then a hung BODY, then a corrupt 2xx: each is unknown after the bounded wait or at once, never success, never resent", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await menuFor(page, "Keynote", "Duplicate cue");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await page.clock.fastForward(16_000);
    await expect(notices(page)).toContainText("No answer from the server in time");
    expect(await mcalls(page)).toHaveLength(1);
    await notices(page).getByRole("button", { name: "Stop tracking" }).click();
    await menuFor(page, "Keynote", "Duplicate cue");
    await expect.poll(async () => (await mcalls(page)).length).toBe(2);
    await hcall(page, "h.mHangBody(1)");
    await page.clock.fastForward(16_000);
    await expect(notices(page)).toContainText("No answer from the server in time");
    await notices(page).getByRole("button", { name: "Stop tracking" }).click();
    await menuFor(page, "Keynote", "Duplicate cue");
    await expect.poll(async () => (await mcalls(page)).length).toBe(3);
    await hcall(page, "h.mRaw(2,200,'<html>captive portal</html>')");
    await expect(notices(page)).toContainText("could not be read");
    await expect(page.getByText("Copied")).toHaveCount(0);
    expect(await mcalls(page)).toHaveLength(3);
    await page.close();
  }, 60_000);

  it("a LATE answer settles the attempt it belongs to (confirmed -> shown, lists refreshed), even after another session was opened", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await menuFor(page, "Keynote", "Duplicate cue");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await page.clock.fastForward(16_000);
    await expect(notices(page)).toContainText("No answer from the server in time");
    await page.getByLabel("Viewing session").click();
    await page.getByRole("option", { name: /Day 2/ }).click(); // another session; the notice is page-level and stays
    await expect(notices(page)).toContainText("No answer from the server in time");
    await hcall(page, "h.mApplyDuplicate(0,'c3')"); // the original request finally answers: applied
    await expect(notices(page)).toContainText("The server has now confirmed it");
    await page.close();
  }, 60_000);

  it("CANCEL CUE: the dialog sends the version it saw; a lost reply keeps the reason, shows unknown inside the dialog AND on the page after closing; a stale refusal is a definite refusal and the reason stays", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await menuFor(page, "Keynote", "Cancel cue…");
    const dlg = page.getByRole("dialog", { name: "Cancel cue" });
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("Speaker withdrew");
    await dlg.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    expect((await mcalls(page))[0]).toMatchObject({ url: "/api/programs/c3/cancel", body: { eventId: "event-1", reason: "Speaker withdrew", version: 1 } });
    await hcall(page, "h.mLose(0)");
    await expect(dlg).toContainText("The connection dropped");
    await expect(dlg.getByLabel(/Reason/)).toHaveValue("Speaker withdrew");
    await expect(dlg.getByRole("button", { name: "Cancel cue" })).toBeDisabled(); // no second send while unknown
    await shot(page, "r1-cancel-unknown-dialog-1024x700");
    await dlg.getByRole("button", { name: "Back" }).click();
    await expect(notices(page)).toContainText("Reason entered: Speaker withdrew");
    await expect(notices(page)).toContainText("The connection dropped");
    await notices(page).getByRole("button", { name: "Stop tracking" }).click();
    // second attempt: the server refuses (stale): definite, reason kept, can be sent again deliberately
    await menuFor(page, "Keynote", "Cancel cue…");
    const dlg2 = page.getByRole("dialog", { name: "Cancel cue" });
    await settle(page, dlg2.getByLabel(/Reason/));
    await dlg2.getByLabel(/Reason/).pressSequentially("Speaker withdrew");
    await dlg2.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(2);
    await hcall(page, "h.mAnswer(1,409,{ok:false,code:'stale',error:'This cue changed since you opened it, so it wasn\\u2019t cancelled. Reload the cue sheet and try again.'})");
    await expect(dlg2).toContainText("This cue changed since you opened it");
    await expect(dlg2.getByLabel(/Reason/)).toHaveValue("Speaker withdrew");
    await expect(dlg2.getByRole("button", { name: "Cancel cue" })).toBeEnabled();
    await page.close();
  }, 60_000);

  it("CANCEL then REINSTATE on the real rows: a confirmed cancel refreshes the list, the menu then offers Reinstate with the NEW version, and a lost reinstate reply is unknown", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await menuFor(page, "Keynote", "Cancel cue…");
    const dlg = page.getByRole("dialog", { name: "Cancel cue" });
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("Speaker withdrew");
    await dlg.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await hcall(page, "h.mApplyCancel(0,'c3','Speaker withdrew')");
    await expect(page.getByText("“Keynote” cancelled")).toBeVisible();
    await page.getByRole("button", { name: "Actions for Keynote" }).click();
    await expect(page.getByRole("menuitem", { name: "Cancel cue…" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Reinstate cue" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(2);
    expect((await mcalls(page))[1]).toMatchObject({ url: "/api/programs/c3/cancel", body: { eventId: "event-1", restore: true, version: 2 } });
    await hcall(page, "h.mLose(1)");
    await expect(notices(page)).toContainText("Reinstate “Keynote”");
    await expect(notices(page)).not.toContainText(/nothing was changed/i);
    await page.close();
  }, 60_000);

  it("ARCHIVE SESSION from the session menu: lost reply is unknown with the reason kept; the check reads the plan; closing the dialog leaves the notice", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Session actions" }).click();
    await page.getByRole("menuitem", { name: "Archive session…" }).click();
    const dlg = page.getByRole("dialog", { name: "Archive show" });
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("Event finished");
    await dlg.getByRole("button", { name: "Archive" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    expect((await mcalls(page))[0]).toMatchObject({ url: `/api/sessions/${S1}/archive`, body: { eventId: "event-1", action: "archive", reason: "Event finished" } });
    await hcall(page, "h.mLose(0)");
    await expect(dlg).toContainText("may or may not have been applied");
    await dlg.getByRole("button", { name: "Back" }).click();
    await expect(notices(page)).toContainText("Archive show: Day 1 • Morning");
    await expect(notices(page)).toContainText("Reason entered: Event finished");
    await page.close();
  }, 60_000);
});

describe("a completed request never closes or resets a NEWER dialog (R2-F2), on the real Plan page", () => {
  const cueDialog = (page: Page) => page.getByRole("dialog", { name: "Cancel cue" });
  async function startCancel(page: Page, cue: string, reason: string, send = true) {
    await menuFor(page, cue, "Cancel cue…");
    const dlg = cueDialog(page);
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially(reason);
    if (send) await dlg.getByRole("button", { name: "Cancel cue" }).click();
    return dlg;
  }

  it("DIFFERENT cue: A pending, closed; B opened and typed; A confirms BEFORE the deadline: B stays open with its reason, A reports its own result, no extra send, and B then sends exactly its own draft", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const a = await startCancel(page, "Keynote", "Reason for A");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await a.getByRole("button", { name: "Close (keeps sending)" }).click();
    await expect(cueDialog(page)).toHaveCount(0);
    const b = await startCancel(page, "Lamp lighting", "Keep B draft", false);
    await hcall(page, "h.mApplyCancel(0,'c3','Reason for A')");
    await expect(page.getByText("“Keynote” cancelled")).toBeVisible();
    await expect(b).toBeVisible();
    await expect(b.getByLabel(/Reason/)).toHaveValue("Keep B draft");
    await expect(b).toContainText("Lamp lighting");
    expect(await mcalls(page)).toHaveLength(1);
    await shot(page, "r2-plan-b-survives-1024x700");
    await b.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(2);
    expect((await mcalls(page))[1]).toMatchObject({ url: "/api/programs/c2/cancel", body: { eventId: "event-1", reason: "Keep B draft", version: 1 } });
    await page.close();
  }, 60_000);

  it("SAME cue reopened: the new dialog shows the request still going, cannot send a second one, and A's confirmation does not close it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const a = await startCancel(page, "Keynote", "Reason for A");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await a.getByRole("button", { name: "Close (keeps sending)" }).click();
    await menuFor(page, "Keynote", "Cancel cue…");
    const again = cueDialog(page);
    await expect(again).toContainText("Sending…");
    await expect(again.getByRole("button", { name: "Cancel cue" })).toBeDisabled(); // no duplicate send
    await hcall(page, "h.mApplyCancel(0,'c3','Reason for A')");
    await expect(page.getByText("“Keynote” cancelled")).toBeVisible();
    await expect(again).toBeVisible(); // the old completion did not close the reopened dialog
    expect(await mcalls(page)).toHaveLength(1);
    await page.close();
  }, 60_000);

  it("AFTER the deadline: A goes unknown at page level, B (opened meanwhile) keeps its draft, and A's late confirmation settles only A's notice", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const a = await startCancel(page, "Keynote", "Reason for A");
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await a.getByRole("button", { name: "Close (keeps sending)" }).click();
    const b = await startCancel(page, "Lamp lighting", "Keep B draft", false);
    await page.clock.fastForward(16_000);
    await expect(notices(page)).toContainText("Cancel “Keynote”");
    await expect(notices(page)).toContainText("No answer from the server in time");
    await hcall(page, "h.mApplyCancel(0,'c3','Reason for A')");
    await expect(notices(page)).toContainText("The server has now confirmed it");
    await expect(b).toBeVisible();
    await expect(b.getByLabel(/Reason/)).toHaveValue("Keep B draft");
    expect(await mcalls(page)).toHaveLength(1);
    await page.close();
  }, 60_000);

  it("SESSION lifecycle, replaced ACTION: archive pending and closed, 'Cancel session' opened and typed; the archive confirms: the cancel dialog and its reason stay", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Session actions" }).click();
    await page.getByRole("menuitem", { name: "Archive session…" }).click();
    const a = page.getByRole("dialog", { name: "Archive show" });
    await settle(page, a.getByLabel(/Reason/));
    await a.getByLabel(/Reason/).pressSequentially("Event finished");
    await a.getByRole("button", { name: "Archive" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await a.getByRole("button", { name: "Close (keeps sending)" }).click();
    await page.getByRole("button", { name: "Session actions" }).click();
    await page.getByRole("menuitem", { name: "Cancel session…" }).click();
    const b = page.getByRole("dialog", { name: "Cancel show" });
    await settle(page, b.getByLabel(/Reason/));
    await b.getByLabel(/Reason/).pressSequentially("Keep B draft");
    await hcall(page, "h.mAnswer(0,200,{ok:true})");
    await expect(page.getByText("Day 1 • Morning archived")).toBeVisible();
    await expect(b).toBeVisible();
    await expect(b.getByLabel(/Reason/)).toHaveValue("Keep B draft");
    expect(await mcalls(page)).toHaveLength(1);
    await page.close();
  }, 60_000);

  it("SESSION lifecycle, different session: archive of Morning pending and closed, viewing Evening and typing an archive reason there; Morning confirms: Evening's dialog and reason stay", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Session actions" }).click();
    await page.getByRole("menuitem", { name: "Archive session…" }).click();
    const a = page.getByRole("dialog", { name: "Archive show" });
    await settle(page, a.getByLabel(/Reason/));
    await a.getByLabel(/Reason/).pressSequentially("Event finished");
    await a.getByRole("button", { name: "Archive" }).click();
    await expect.poll(async () => (await mcalls(page)).length).toBe(1);
    await a.getByRole("button", { name: "Close (keeps sending)" }).click();
    await page.getByLabel("Viewing session").click();
    await page.getByRole("option", { name: /Evening/ }).click();
    await page.getByRole("button", { name: "Session actions" }).click();
    await page.getByRole("menuitem", { name: "Archive session…" }).click();
    const b = page.getByRole("dialog", { name: "Archive show" });
    await expect(b).toContainText("Day 1 • Evening");
    await settle(page, b.getByLabel(/Reason/));
    await b.getByLabel(/Reason/).pressSequentially("Keep B draft");
    await hcall(page, "h.mAnswer(0,200,{ok:true})");
    await expect(page.getByText("Day 1 • Morning archived")).toBeVisible();
    await expect(b).toBeVisible();
    await expect(b).toContainText("Day 1 • Evening");
    await expect(b.getByLabel(/Reason/)).toHaveValue("Keep B draft");
    expect(await mcalls(page)).toHaveLength(1);
    await page.close();
  }, 60_000);
});

describe("cue save conflict UI on the real ProgramForm (KF-118, F2)", () => {
  it("a field_conflict keeps the draft, lists each clash with both values, Use theirs / Keep mine move the base, and the retry sends the rebased base", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Edit Keynote" }).click();
    const dlg = page.getByRole("dialog");
    await settle(page, dlg.getByLabel(/Duration/));
    await dlg.getByLabel(/Duration/).fill("25");
    await dlg.getByRole("button", { name: /Show.*(details|presenter)/i }).first().click().catch(() => {});
    await dlg.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(async () => (await mcalls(page)).filter((c) => c.method === "PATCH").length).toBe(1);
    const sent = (await mcalls(page)).find((c) => c.method === "PATCH")!;
    expect(sent.url).toBe("/api/programs/c3");
    expect(sent.body).toMatchObject({ version: 1, duration: 25, base: { duration: 10 } });
    await hcall(page, "h.mAnswer(0,409,{ok:false,code:'field_conflict',error:'Someone else changed the same fields you did.',conflicts:[{field:'duration',yours:25,theirs:30},{field:'presenter_contact',yours:'mine@example.test',theirs:'theirs@example.test'}]})");
    const list = dlg.getByRole("list", { name: "Fields changed by both of you" });
    await expect(list).toBeVisible();
    await expect(list).toContainText("Yours: 25");
    await expect(list).toContainText("Theirs: 30");
    await expect(list).toContainText("Yours: mine@example.test");
    await expect(list).toContainText("Theirs: theirs@example.test");
    await expect(dlg.getByLabel(/Duration/)).toHaveValue("25"); // draft preserved
    await shot(page, "r1-conflict-ui-1024x700");
    await list.getByRole("listitem").filter({ hasText: "Theirs: 30" }).getByRole("button", { name: "Use theirs" }).click();
    await expect(dlg.getByLabel(/Duration/)).toHaveValue("30");
    await list.getByRole("listitem").filter({ hasText: "theirs@example.test" }).getByRole("button", { name: "Keep mine" }).click();
    await expect(list).toHaveCount(0);
    await dlg.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(async () => (await mcalls(page)).filter((c) => c.method === "PATCH").length).toBe(2);
    const retry = (await mcalls(page)).filter((c) => c.method === "PATCH")[1];
    expect(retry.body).toMatchObject({ version: 1, duration: 30, base: { duration: 30, presenterContact: "theirs@example.test" } });
    await page.close();
  }, 60_000);
});
