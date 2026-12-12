// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";

// Mounted tests of the REAL Batch 1 components (run basis, amendment approval, acknowledgement, archive/cancel dialogs,
// data-ownership panel) in a real Chromium with real keystrokes, at phone and short-landscape sizes. Network is replaced
// by a scripted fixture in entry.tsx: no server, database or shared demo is involved. Skipped, loudly, where Chromium cannot launch.
//   npx vitest run qa/p1-batch1
const root = path.resolve(__dirname, "../..");
const SHOTS = process.env.P1B1_SHOTS_DIR ?? "";
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";

const STUBS: Record<string, string> = {
  "@/lib/event-context": `export const useEventId=()=> 'event-1';export const useCanEdit=()=>true;export const useIsOwner=()=>true;`,
  "server-only": `export {};`,
};

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "p1b1-"));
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
          b.onResolve({ filter: /^(@\/lib\/event-context|server-only)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js", resolveDir: root }));
          b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
        },
      },
    ],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><body style="background:#0b0b0c;color:#f4f4f5"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 90_000);
afterAll(async () => {
  await browser?.close();
});

const PHONE = { width: 390, height: 844 };
const SHORT = { width: 1024, height: 600 };
async function open(cfg: Record<string, unknown>, size = PHONE): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return page;
}
const hits = (page: Page) => page.evaluate("window.__hits") as Promise<{ method: string; url: string; body: Record<string, unknown> | null }[]>;
const done = async (page: Page) => ((await page.evaluate("window.__done")) as string[]).filter((x) => x !== "applied");
const noHScroll = async (page: Page) => expect(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.waitForTimeout(400); // let any open/close transition finish
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
// The dialog moves focus to its first control one animation frame after it opens; wait for that, then click the field,
// so typed characters are never sent to a control that is about to lose focus.
const settle = async (page: Page, field: ReturnType<Page["getByLabel"]>) => {
  await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
  await field.click();
};
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

describe("Batch 1 components, mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[p1-batch1 mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("run basis: says which issued version the run follows, what changed, and that the screens are not pinned (phone and short landscape, no sideways scroll)", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const size of [PHONE, SHORT]) {
      const page = await open({ c: "run-basis" }, size);
      await expect(page.getByText("This run follows: Issued version 2")).toBeVisible();
      await expect(page.locator("[data-run-drift]")).toContainText("1 moved, 1 edited");
      await expect(page.locator("[data-run-drift]")).toContainText("touches the cue on air");
      await expect(page.getByText("show the current plan, not version 2")).toBeVisible();
      await noHScroll(page);
      if (size === PHONE) await shot(page, "run-basis-phone-390x844");
      await page.close();
    }
  }, 30_000);

  it("amendment approval: the owner can approve with a typed note; an editor sees who can approve and has no approve button", async (ctx) => {
    if (SKIP(ctx)) return;
    const owner = await open({ c: "approval" });
    await expect(owner.getByRole("group", { name: "Review before issuing" })).toContainText("A show is running and this change touches it.");
    await owner.getByLabel(/Why is this change being made now/).pressSequentially("Speaker arrives late");
    await owner.keyboard.press("Tab");
    await owner.getByRole("button", { name: "Approve and issue" }).focus();
    await shot(owner, "amendment-approval-owner-phone-390x844");
    await owner.keyboard.press("Enter"); // keyboard activation
    expect(await done(owner)).toEqual(["approve:Speaker arrives late"]);
    await noHScroll(owner);
    await owner.close();
    const editor = await open({ c: "approval", ownerRequired: true });
    await expect(editor.getByText("Only the event owner can approve")).toBeVisible();
    await expect(editor.getByRole("button", { name: "Approve and issue" })).toHaveCount(0);
    await shot(editor, "amendment-approval-editor-phone-390x844");
    await editor.close();
  }, 30_000);

  it("acknowledgement: shows what changed, asks again by name, posts one acknowledgement, and the owner sees where each member stands", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "ack" }, SHORT);
    await expect(page.getByText("What changed from version 2 to version 3:")).toBeVisible();
    await expect(page.getByText("Keynote starts 10 minutes later")).toBeVisible();
    await page.getByRole("button", { name: "I have read version 3 and understand it" }).click();
    await expect.poll(async () => (await hits(page)).filter((h) => h.method === "POST").length).toBe(1);
    const post = (await hits(page)).find((h) => h.method === "POST")!;
    expect(post.url).toContain("/issues/i3/acknowledge");
    expect(post.body).toEqual({ state: "acknowledged" });
    await page.getByText("Who has acknowledged version 3").click();
    await expect(page.getByText("Mina")).toBeVisible();
    await shot(page, "acknowledgement-1024x600");
    await noHScroll(page);
    await page.close();
  }, 30_000);

  it("archive: needs a reason before it can be submitted, keyboard works, sends action+reason, closes on success", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "archive" });
    const dlg = page.getByRole("dialog", { name: "Archive show" });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Archive" })).toBeDisabled();
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("ok"); // two characters: still not enough
    await expect(dlg.getByRole("button", { name: "Archive" })).toBeDisabled();
    await dlg.getByLabel(/Reason/).pressSequentially("ay, event finished");
    await shot(page, "archive-dialog-phone-390x844");
    await dlg.getByRole("button", { name: "Archive" }).click();
    await expect.poll(async () => (await done(page)).length).toBe(1);
    const post = (await hits(page)).find((h) => h.method === "POST")!;
    expect(post.url).toContain("/api/sessions/s1/archive");
    expect(post.body).toEqual({ eventId: "event-1", action: "archive", reason: "okay, event finished" });
    expect((await done(page))[0]).toBe("done:Day 1 • Morning archived");
    await noHScroll(page);
    await page.close();
  }, 30_000);

  it("a refused archive (the show is running) keeps the dialog open and shows the server's words", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "cancel-show", fail: "This show is running. Finish or stop it first." });
    const dlg = page.getByRole("dialog", { name: "Cancel show" });
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("Speaker pulled out");
    await dlg.getByRole("button", { name: "Cancel show" }).click();
    await expect(dlg.getByRole("alert")).toHaveText("This show is running. Finish or stop it first.");
    expect(await done(page)).toEqual([]);
    await page.close();
  }, 30_000);

  it("cue cancel: reason required, posts to the cancel route with the reason, then closes", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "cue-cancel" }, SHORT);
    const dlg = page.getByRole("dialog", { name: "Cancel cue" });
    await expect(dlg.getByRole("button", { name: "Cancel cue" })).toBeDisabled();
    await settle(page, dlg.getByLabel(/Reason/));
    await dlg.getByLabel(/Reason/).pressSequentially("Speaker unavailable");
    await dlg.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await done(page)).length).toBe(1);
    const post = (await hits(page)).find((h) => h.method === "POST")!;
    expect(post.url).toContain("/api/programs/p1/cancel");
    expect(post.body).toEqual({ eventId: "event-1", reason: "Speaker unavailable", version: 1 });
    await page.close();
  }, 30_000);

  it("data ownership: a closed disclosure that opens by keyboard and states the source, timing and what happens on failure", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "ownership" });
    const summary = page.getByText("Data sources and updates");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Edited in KramFlow")).toBeVisible();
    await expect(page.getByText(/If it fails:/).first()).toBeVisible();
    await expect(page.getByText(/Approved data is copied into KramFlow once/).first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/who wins|KramFlow wins|imported file wins/i);
    await shot(page, "data-ownership-phone-390x844");
    await noHScroll(page);
    await page.close();
  }, 30_000);
});

// ---- R2-F1: the real provider under React Strict Mode (effect setup, cleanup, setup) and under a real unmount ----
async function openStrict(cfg: Record<string, unknown>): Promise<{ page: Page; errors: string[] }> {
  const page = await browser!.newPage({ viewport: SHORT });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.clock.install();
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return { page, errors };
}
async function submitCancel(page: Page, reason = "Speaker withdrew") {
  const dlg = page.getByRole("dialog", { name: "Cancel cue" });
  await settle(page, dlg.getByLabel(/Reason/));
  await dlg.getByLabel(/Reason/).pressSequentially(reason);
  await dlg.getByRole("button", { name: "Cancel cue" }).click();
  return dlg;
}

describe("shared mutation lifecycle under React Strict Mode and real unmount (R2-F1)", () => {
  it("Strict Mode + a dropped answer: unknown is visible and ACTIONABLE (not stuck on Sending), reason kept, Stop tracking frees the dialog", async (ctx) => {
    if (SKIP(ctx)) return;
    const { page, errors } = await openStrict({ c: "cue-cancel", strict: true, mode: "reject" });
    const dlg = await submitCancel(page);
    await expect(dlg).toContainText("The connection dropped");
    await expect(dlg).not.toContainText("Sending…");
    await expect(dlg.getByRole("button", { name: "Check what the server shows" })).toBeVisible();
    await expect(dlg.getByLabel(/Reason/)).toHaveValue("Speaker withdrew");
    await expect(dlg.getByRole("button", { name: "Cancel cue" })).toBeDisabled();
    await shot(page, "r2-strict-unknown-1024x600");
    await dlg.getByRole("button", { name: "Stop tracking" }).click();
    await expect(dlg.getByRole("button", { name: "Cancel cue" })).toBeEnabled();
    expect(errors).toEqual([]);
    await page.close();
  }, 40_000);

  it("Strict Mode + never-arrived, + hung body: the deadline makes each unknown", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const mode of ["hang", "hangbody"] as const) {
      const { page } = await openStrict({ c: "cue-cancel", strict: true, mode });
      const dlg = await submitCancel(page);
      await expect(dlg).toContainText("Sending…");
      await page.clock.fastForward(16_000);
      await expect(dlg).toContainText("No answer from the server in time");
      await expect(dlg.getByRole("button", { name: "Stop tracking" })).toBeVisible();
      await page.close();
    }
  }, 40_000);

  it("Strict Mode + a refusal and + a success", async (ctx) => {
    if (SKIP(ctx)) return;
    const refused = await openStrict({ c: "cue-cancel", strict: true, fail: "This cue changed since you opened it." });
    const d1 = await submitCancel(refused.page);
    await expect(d1.getByRole("alert")).toHaveText("This cue changed since you opened it.");
    await expect(d1.getByRole("button", { name: "Cancel cue" })).toBeEnabled();
    await refused.page.close();
    const ok = await openStrict({ c: "cue-cancel", strict: true });
    await submitCancel(ok.page);
    await expect.poll(async () => (await done(ok.page)).includes("done")).toBe(true);
    await ok.page.close();
  }, 40_000);

  it("REAL unmount BEFORE the deadline: the answer arrives later and nothing is called, shown or thrown", async (ctx) => {
    if (SKIP(ctx)) return;
    const { page, errors } = await openStrict({ c: "life", mode: "release" });
    await submitCancel(page);
    await expect.poll(async () => (await hits(page)).filter((x) => x.method === "POST").length).toBe(1);
    await page.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Unmount page").click()`); // the dialog makes the rest of the page inert, so click from script
    await expect(page.getByText("page gone")).toBeVisible();
    await page.evaluate("window.__release(true)");
    await page.waitForTimeout(300);
    expect(await page.evaluate("window.__done")).toEqual([]); // no onDone, no onApplied
    expect(errors).toEqual([]);
    await page.close();
  }, 40_000);

  it("REAL unmount AFTER the timeout: the late answer is also silent", async (ctx) => {
    if (SKIP(ctx)) return;
    const { page, errors } = await openStrict({ c: "life", mode: "release" });
    const dlg = await submitCancel(page);
    await page.clock.fastForward(16_000);
    await expect(dlg).toContainText("No answer from the server in time");
    await page.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Unmount page").click()`); // the dialog makes the rest of the page inert, so click from script
    await page.evaluate("window.__release(true)");
    await page.waitForTimeout(300);
    expect(await page.evaluate("window.__done")).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  }, 40_000);
});

describe("keep a rehearsal (KF-149), mounted", () => {
  it("saves a NAMED rehearsal once, with the run id chosen by this screen and its own passes; says it is kept apart from the live show", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "save-rehearsal" }, SHORT);
    const form = page.getByRole("region", { name: "Save this rehearsal" });
    await expect(form).toContainText("Nothing on any live screen or device is affected");
    await form.getByLabel("Notes (optional)").fill("Mic 2 crackled");
    await form.getByLabel("Name").fill("Dress rehearsal 1");
    await form.getByRole("button", { name: "Save rehearsal" }).click();
    await expect(page.getByText("Rehearsal saved. It is kept apart from the live show.")).toBeVisible();
    const post = (await hits(page)).filter((x) => x.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0].url).toContain("/api/events/event-1/rehearsals");
    expect(post[0].body).toMatchObject({ showId: "s1", name: "Dress rehearsal 1", notes: "Mic 2 crackled", passes: [{ programId: "p1" }] });
    expect(String(post[0].body!.runId)).toMatch(/^[0-9a-f-]{36}$/);
    await shot(page, "b2-save-rehearsal-1024x600");
    await page.close();
  }, 30_000);
  it("a lost answer is UNKNOWN (never 'not saved'); the check reads the list by the run id; nothing is sent twice by itself", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "save-rehearsal", mode: "reject" }, SHORT);
    const form = page.getByRole("region", { name: "Save this rehearsal" });
    await form.getByRole("button", { name: "Save rehearsal" }).click();
    await expect(form).toContainText("The connection dropped");
    await expect(form.getByRole("button", { name: "Save rehearsal" })).toBeDisabled();
    expect((await hits(page)).filter((x) => x.method === "POST")).toHaveLength(1);
    await form.getByRole("button", { name: "Check what the server shows" }).click();
    await expect(form).toContainText("does not list this rehearsal yet");
    expect((await hits(page)).filter((x) => x.method === "POST")).toHaveLength(1);
    await page.close();
  }, 30_000);
  it("a refusal (not installed) is said plainly and the draft stays", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ c: "save-rehearsal", fail: "Saving rehearsals isn't installed on this database yet. Your rehearsal was not saved." }, SHORT);
    const form = page.getByRole("region", { name: "Save this rehearsal" });
    await form.getByLabel("Name").fill("Keep me");
    await form.getByRole("button", { name: "Save rehearsal" }).click();
    await expect(form.getByRole("alert")).toContainText("isn't installed on this database yet");
    await expect(form.getByLabel("Name")).toHaveValue("Keep me");
    await expect(form.getByRole("button", { name: "Save rehearsal" })).toBeEnabled();
    await page.close();
  }, 30_000);
});
