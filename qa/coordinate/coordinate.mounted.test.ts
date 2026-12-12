// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";
import { KIND_IDS, KINDS, type FieldSpec } from "@/lib/domain/ops-records";

vi.setConfig({ testTimeout: 60_000 });
// C01–C07, mounted: the REAL Records screen (StrictMode, real mutation tracker, identity and draft primitives, the real server record functions over the in-memory model, and the real
// capability test for what each role may write) behind a disposable transport. Reads can be held or answered with a malformed body. NOT a database, RLS, router or realtime proof.
const SHOTS = process.env.C_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry.tsx"), path.join(__dirname, "../p2-r1/records-fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Row = Record<string, unknown>;
type Cfg = { userId?: string; role?: string; kind?: string; seed?: Row[]; target?: { kind: string; id: string } };
const errorsOf = new WeakMap<Page, string[]>();
async function open(cfg: Cfg = {}, size = { width: 1100, height: 1000 }, clock = false): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  if (clock) await page.clock.install();
  const errs: string[] = []; errorsOf.set(page, errs);
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("[data-records]").waitFor();
  await ready(page);
  return page;
}
// The first read has ended (not "Loading…"): written without the new markup, so the same test can be run against the frozen source.
const ready = (p: Page) => p.waitForFunction(() => !!document.querySelector('[data-records] section[aria-label$=" list"]') && !(document.querySelector('[data-records] section[aria-label$=" list"] [role=status]')?.textContent ?? "").includes("Loading"));
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const co = (p: Page, e: string) => p.evaluate(`window.__coord.${e}`);
const nav = (p: Page, kind: string | null, target: { kind: string; id: string } | null) => p.evaluate(([k, t]) => (window as unknown as { __nav: (l: unknown) => void }).__nav({ kind: k, target: t }), [kind, target] as const);
const press = (p: Page, name: string | RegExp, exact = true) => p.getByRole("button", { name, exact: typeof name === "string" ? exact : false }).click();
const log = (p: Page, method: string) => h<{ method: string; url: string; body: Row | null; status: number }[]>(p, "log()").then((l) => l.filter((x) => x.method === method));
const row = (id: string, kind: string, data: Row, o: Row = {}): Row => ({ id, event_id: "fixture-event", kind, state: KINDS[kind as keyof typeof KINDS] && (KINDS[kind as keyof typeof KINDS] as { states?: string[] }).states?.[0] || null, version: 1, created_by: "manager-a", created_by_name: "Manager A", created_at: "2026-11-06T10:00:00Z", updated_at: "2026-11-06T10:00:00Z", removed_at: null, data, ...o });
const rowEl = (p: Page, id: string) => p.locator(`[data-record="${id}"]`);
const FAMILY: Record<string, string> = { crew: "Crew", resources: "Resources", backstage: "Backstage", collaboration: "Collaboration", run: "Run record", media: "Documents and displays", templates: "Templates", shows: "Shows", timing: "Timing roles" };
const goKind = async (p: Page, kind: string) => { const k = KINDS[kind as keyof typeof KINDS]; await press(p, FAMILY[k.family]); if (Object.values(KINDS).filter((x) => x.family === k.family).length > 1) await press(p, k.label); };
const shot = async (p: Page, name: string) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };

describe("controls: create and read back; every kind renders", () => {
  it("creates a task and reads it back with its details", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task" });
    await p.getByLabel("Task *", { exact: true }).fill("Call the venue");
    await press(p, "Add task");
    await expect(rowEl(p, (await h<{ id: string }[]>(p, "records()"))[0].id)).toContainText("Call the venue");
    expect(await log(p, "POST")).toHaveLength(1);
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("all 28 kinds: each family and kind renders its form or system note, its list, its saved row and details, with no page error", async (ctx) => {
    if (SKIP(ctx)) return;
    const fill = (f: FieldSpec): unknown => f.type === "number" ? 3 : f.type === "bool" ? true : f.type === "list" ? ["alpha", "beta"] : f.type === "datetime" ? "2026-11-06T09:30:00Z" : f.type === "select" ? f.options![0] : f.type === "longtext" ? "Some words\nover two lines" : "value";
    const seed = KIND_IDS.map((k) => row(`r-${k}`, k, Object.fromEntries(Object.entries(KINDS[k].fields).map(([key, f]) => [key, fill(f as FieldSpec)]))));
    const p = await open({ kind: "task", seed });
    for (const k of KIND_IDS) {
      await goKind(p, k);
      await expect(p.locator(`[data-record="r-${k}"]`), `${k} row`).toBeVisible();
      if ((KINDS[k] as { systemOnly?: boolean }).systemOnly) await expect(p.getByText("These are created when someone uses")).toBeVisible();
      else await expect(p.getByRole("heading", { name: `New ${KINDS[k].label.toLowerCase()}`, exact: true })).toBeVisible();
      expect(await p.locator(`[data-record="r-${k}"] [data-details]`).count(), `${k} details`).toBe(1);
    }
    expect(KIND_IDS).toHaveLength(28);
    expect(errorsOf.get(p)).toEqual([]);
  });
});

describe("C01: owned, honest reads", () => {
  it("a pending kind switch hides the old kind's rows and does not authorize the new form from the old answer; the late answer of the old kind is ignored", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "availability", seed: [row("a1", "availability", { person: "ALICE AVAILABILITY", start: "2026-11-06T09:00:00Z", end: "2026-11-06T10:00:00Z" })] });
    await expect(rowEl(p, "a1")).toBeVisible();
    await co(p, "hold = 'credential'");
    await press(p, "Credential");
    await expect(p.getByRole("status").filter({ hasText: "Loading…" })).toBeVisible();
    await expect(rowEl(p, "a1")).toHaveCount(0);
    await expect(p.getByRole("heading", { name: "New credential", exact: true })).toBeVisible();
    await expect(p.getByRole("button", { name: "Add credential", exact: true })).toBeDisabled();
    await expect(p.locator("#create-why")).toContainText("Checking what you may add");
    // leave before the answer comes: the held answer for credential must not show under availability
    await co(p, "hold = null");
    await press(p, "Availability");
    await expect(rowEl(p, "a1")).toBeVisible();
    await co(p, "release()");
    await p.waitForTimeout(150);
    await expect(rowEl(p, "a1")).toBeVisible();
    await expect(p.getByRole("heading", { name: "New availability", exact: true })).toBeVisible();
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("a read that never answers ends after the deadline with a recoverable message; the old kind's rows stay hidden; Try again recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "availability", seed: [row("a1", "availability", { person: "ALICE AVAILABILITY", start: "2026-11-06T09:00:00Z", end: "2026-11-06T10:00:00Z" })] }, undefined, true);
    await co(p, "bad = 'hang'");
    await press(p, "Credential");
    await p.clock.runFor(65_000);
    await expect(p.locator("[data-read-failed]")).toContainText("took too long");
    await expect(p.locator("[data-read-failed]")).toContainText("not “none”");
    await expect(rowEl(p, "a1")).toHaveCount(0);
    await expect(p.getByRole("button", { name: "Add credential", exact: true })).toBeDisabled();
    await co(p, "bad = null");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-list-state=ready]")).toBeVisible();
    await expect(p.getByRole("button", { name: "Add credential", exact: true })).toBeEnabled();
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("a body that never ends is a timeout, not an empty list", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task" }, undefined, true);
    await co(p, "bad = 'hangBody'");
    await press(p, "Comment");
    await p.clock.runFor(65_000);
    await expect(p.locator("[data-read-failed]")).toContainText("took too long");
    await expect(p.getByText("None yet")).toHaveCount(0);
  });
  for (const bad of ["noViewer", "viewerTypes", "noWritable", "recordNoData", "recordWrongKind", "recordNoId", "recordBadVersion", "recordsNotArray", "okOnly", "html", "e503", "otherAccount"]) {
    it(`malformed answer "${bad}" is a failed read, never a crash and never an empty list`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ kind: "task" });
      await co(p, `bad = '${bad}'`);
      await press(p, "Comment");
      await expect(p.locator("[data-read-failed]")).toBeVisible();
      await expect(p.getByText("None yet")).toHaveCount(0);
      await expect(p.getByRole("button", { name: "Add comment", exact: true })).toBeDisabled();
      expect(errorsOf.get(p)).toEqual([]);
      await co(p, "bad = null");
      await p.getByRole("button", { name: "Try again" }).click();
      await ready(p);
    });
  }
  it("a failed refresh of the SAME kind keeps the list, labels it stale, keeps the typed draft, and recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed: [row("t1", "task", { title: "Existing task" })] });
    await p.getByLabel("Task *", { exact: true }).fill("Typed but unsent");
    await co(p, "bad = 'e503'");
    await press(p, "Collaboration");
    await press(p, "Task");
    await expect(p.locator("[data-read-failed]")).toBeVisible(); // the first read of this kind after the switch failed: no data from elsewhere is shown
    await co(p, "bad = null");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect(rowEl(p, "t1")).toBeVisible();
    await expect(p.getByLabel("Task *", { exact: true })).toHaveValue("Typed but unsent");
    await co(p, "bad = 'e503'");
    // refresh the same context through a successful add: its follow-up read fails
    await p.getByLabel("Task *", { exact: true }).fill("Second task");
    await press(p, "Add task");
    await expect(p.locator("[data-stale]")).toContainText("it may be out of date");
    await expect(rowEl(p, "t1")).toBeVisible();
    await co(p, "bad = null");
    await p.locator("[data-stale]").getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-stale]")).toHaveCount(0);
    await expect(p.locator("[data-record]")).toHaveCount(2);
  });
  it("a refusal removes private data (form, draft, queue); a transient failure or a switch keeps queued notes and drafts", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "comment" });
    await p.context().setOffline(true);
    await p.getByLabel("About *").selectOption("cue");
    await p.getByLabel("Target *", { exact: true }).fill("cue-1");
    await p.getByLabel("Comment *", { exact: true }).fill("Queued while offline");
    await press(p, "Add comment");
    await expect(p.locator("[data-queue-entry]")).toHaveCount(1);
    // still offline: nothing is sent on its own, so the queued note stays while kinds load and fail
    await p.getByLabel("Comment *", { exact: true }).fill("Typed draft stays");
    // a switch with a held read keeps the queue and the other kind's draft
    await co(p, "hold = 'task'");
    await press(p, "Task");
    await expect(p.locator("[data-queue-entry]")).toHaveCount(1);
    await expect(p.locator("[data-list-state=loading]")).toBeVisible();
    await co(p, "hold = null"); await co(p, "release()");
    await ready(p);
    await expect(p.locator("[data-queue-entry]")).toHaveCount(1);
    await press(p, "Comment");
    await expect(p.getByLabel("Comment *", { exact: true })).toHaveValue("Typed draft stays");
    // a transient failure keeps them too
    await co(p, "bad = 'e503'");
    await press(p, "Task");
    await expect(p.locator("[data-read-failed]")).toBeVisible();
    await expect(p.locator("[data-queue-entry]")).toHaveCount(1);
    // a refusal removes everything private
    await co(p, "bad = 'refused'");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-refused]")).toBeVisible();
    await expect(p.locator("[data-queue-entry]")).toHaveCount(0);
    expect(Object.keys(await h<Record<string, string>>(p, "storage()")).filter((k) => k.includes("draft"))).toEqual([]);
    expect(errorsOf.get(p)).toEqual([]);
  });
});

describe("C02: list fields keep what is typed", () => {
  const items = (p: Page) => p.getByLabel("Items *", { exact: true });
  const selectAll = (p: Page) => items(p).evaluate((el: HTMLTextAreaElement) => { el.focus(); el.select(); });
  const caretEnd = (p: Page) => items(p).evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  it("real keystrokes keep spaces and Enter; a trailing newline and a multiline paste are kept; the payload is the array", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "prep_checklist" });
    await p.getByLabel("Role *", { exact: true }).fill("Audio");
    await items(p).pressSequentially("Mic pack");
    await items(p).press("Enter");
    await items(p).pressSequentially("Stage left");
    expect(await items(p).inputValue()).toBe("Mic pack\nStage left");
    await items(p).press("Enter");
    expect(await items(p).inputValue()).toBe("Mic pack\nStage left\n"); // a trailing newline stays while typing
    await items(p).press("Backspace");
    await selectAll(p);
    await p.keyboard.insertText("  First  \n\n   Second one \nThird\n");
    expect(await items(p).inputValue()).toBe("  First  \n\n   Second one \nThird\n"); // a multiline paste is kept raw
    await selectAll(p);
    await p.keyboard.insertText("Mic pack\nStage left");
    await press(p, "Add prep checklist");
    await expect.poll(async () => (await log(p, "POST")).length).toBe(1);
    expect(((await log(p, "POST"))[0].body as { data: Row }).data.items).toEqual(["Mic pack", "Stage left"]);
    const saved = (await h<{ data: Row }[]>(p, "records()"))[0];
    expect(saved.data.items).toEqual(["Mic pack", "Stage left"]);
    await expect(p.locator("[data-record]")).toContainText("Mic pack");
  });
  it("editing and removing entries in the middle works; blank and padded lines are normalized once, at submission", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "prep_checklist" });
    await p.getByLabel("Role *", { exact: true }).fill("Audio");
    await items(p).fill("one\ntwo\nthree");
    await items(p).press("ArrowUp"); // from the end of "three" to the end of "two"
    for (let i = 0; i < 3; i++) await items(p).press("Backspace");
    await items(p).pressSequentially("  2 ");
    expect(await items(p).inputValue()).toBe("one\n  2 \nthree");
    await caretEnd(p); await items(p).press("Enter"); await items(p).press("Enter");
    await press(p, "Add prep checklist");
    await expect.poll(async () => (await log(p, "POST")).length).toBe(1);
    expect(((await log(p, "POST"))[0].body as { data: Row }).data.items).toEqual(["one", "2", "three"]);
  });
  it("raw text survives a validation refusal and a reload; nothing is sent for blank-only text", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "prep_checklist" });
    await p.getByLabel("Role *", { exact: true }).fill("Audio");
    await items(p).fill("  \n \n");
    await press(p, "Add prep checklist");
    await expect(p.getByText(/required|Items/i).first()).toBeVisible();
    expect(await items(p).inputValue()).toBe("  \n \n");
    await items(p).fill("Mic pack\nStage left\n");
    await p.waitForTimeout(100);
    await p.reload();
    await p.locator("[data-records]").waitFor();
    await expect(items(p)).toHaveValue("Mic pack\nStage left\n");
    await expect(p.locator("[data-draft-restored]")).toBeVisible();
  });
  it("an unknown outcome keeps the exact frozen payload and the newer raw text typed after sending", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "prep_checklist" });
    await h(p, "mode.hold = 1");
    await p.getByLabel("Role *", { exact: true }).fill("Audio");
    await items(p).fill("Mic pack\nStage left");
    await press(p, "Add prep checklist");
    await expect.poll(() => h<number>(p, "held()")).toBe(1);
    await caretEnd(p);
    await items(p).pressSequentially(" more\n");
    await h(p, "release(0)");
    await expect(p.locator("[data-late-note]")).toContainText("What you typed since was kept");
    expect(await items(p).inputValue()).toBe("Mic pack\nStage left more\n");
    const posts = await log(p, "POST");
    expect(posts).toHaveLength(1);
    expect((posts[0].body as { data: Row }).data.items).toEqual(["Mic pack", "Stage left"]);
  });
});

describe("C03: saved details", () => {
  it("a saved technical document can be reviewed and its link opened by an explicit click", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "tech_doc" });
    const requests: string[] = [];
    p.on("request", (r) => requests.push(r.url()));
    await p.getByLabel("Title *", { exact: true }).fill("Stage plot");
    await p.getByLabel("Version *", { exact: true }).fill("v7");
    await p.getByLabel("Link", { exact: true }).fill("https://qa.test/stage.pdf");
    await press(p, "Add technical document");
    const r = p.locator("[data-record]");
    await expect(r).toBeVisible();
    await expect(r.locator("[data-details]")).not.toHaveAttribute("open", "");
    await r.locator("summary").click();
    await expect(r.locator('[data-detail="version"]')).toContainText("Version");
    await expect(r.locator('[data-detail="version"]')).toContainText("v7");
    const link = r.getByRole("link", { name: "Open link: https://qa.test/stage.pdf" });
    await expect(link).toHaveAttribute("href", "https://qa.test/stage.pdf");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    expect(requests.filter((u) => u.includes("qa.test"))).toEqual([]); // nothing fetched automatically
  });
  it("only web links are links; other schemes are shown as text and never opened", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = [row("d1", "tech_doc", { title: "Evil", version: "1", url: "javascript:alert(1)" }), row("d2", "tech_doc", { title: "Data", version: "1", url: "data:text/html,hi" }), row("d3", "tech_doc", { title: "Mixed", version: "1", url: "HTTPS://Example.com/a b" })];
    const p = await open({ kind: "tech_doc", seed });
    for (const id of ["d1", "d2", "d3"]) await rowEl(p, id).locator("summary").click();
    await expect(rowEl(p, "d1").getByRole("link")).toHaveCount(0);
    await expect(rowEl(p, "d1")).toContainText("not opened");
    await expect(rowEl(p, "d2").getByRole("link")).toHaveCount(0);
    await expect(rowEl(p, "d3").getByRole("link")).toHaveCount(1);
  });
  it("task owner and due date, notes, and an incident's resolution are reviewable; no JSON; empty fields are not listed", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed: [row("t1", "task", { title: "Rig the truss", owner: "Sam Rivera", dueAt: "2026-11-07T08:30:00Z", targetKind: "cue", targetId: "cue-9" })] });
    await rowEl(p, "t1").locator("summary").click();
    await expect(rowEl(p, "t1").locator('[data-detail="owner"]')).toContainText("Sam Rivera");
    await expect(rowEl(p, "t1").locator('[data-detail="dueAt"]')).toContainText("Due");
    await expect(rowEl(p, "t1").locator('[data-detail="ownerUserId"]')).toHaveCount(0);
    expect(await rowEl(p, "t1").innerText()).not.toContain("{");
    await goKind(p, "incident");
    await h(p, "records()"); // no-op: ensure the harness is alive
    const q = await open({ kind: "incident", seed: [row("i1", "incident", { summary: "Cable fault", at: "2026-11-06T11:00:00Z", severity: "minor", resolution: "Swapped the cable", evidence: ["photo-1", "photo-2"] }, { state: "resolved" })] });
    await rowEl(q, "i1").locator("summary").click();
    await expect(rowEl(q, "i1").locator('[data-detail="resolution"]')).toContainText("Swapped the cable");
    await expect(rowEl(q, "i1").locator('[data-detail="evidence"] li')).toHaveCount(2);
  });
});

describe("C04: the link's kind and target drive the form", () => {
  const seed = [
    row("ca", "comment", { targetKind: "cue", targetId: "cue-a", body: "Saved A" }),
    row("cb", "comment", { targetKind: "cue", targetId: "cue-b", body: "Saved B" }),
    row("sa", "comment", { targetKind: "show", targetId: "cue-a", body: "Show note, same id" }),
  ];
  const A = { kind: "cue", id: "cue-a" }, B = { kind: "cue", id: "cue-b" };
  it("filters by target kind AND id; the heading, list and form agree", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "comment", seed, target: A });
    await expect(rowEl(p, "ca")).toBeVisible();
    await expect(rowEl(p, "cb")).toHaveCount(0);
    await expect(rowEl(p, "sa")).toHaveCount(0); // same id, different kind
    await expect(p.locator("[data-target-id]")).toHaveText("cue-a");
    await expect(p.getByLabel("Target *", { exact: true })).toHaveValue("cue-a");
    await expect(p.getByLabel("Target *", { exact: true })).toHaveAttribute("readonly", "");
  });
  it("moving A to B keeps A's draft with A, shows B's list and form, and sends B's text to B; coming back restores A's draft", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "comment", seed, target: A });
    await p.getByLabel("Comment *", { exact: true }).fill("Draft for A");
    await nav(p, "comment", B);
    await expect(p.locator("[data-target-id]")).toHaveText("cue-b");
    await expect(rowEl(p, "cb")).toBeVisible();
    await expect(rowEl(p, "ca")).toHaveCount(0);
    await expect(p.getByLabel("Target *", { exact: true })).toHaveValue("cue-b");
    await expect(p.getByLabel("Comment *", { exact: true })).toHaveValue(""); // A's text is not carried to B
    await p.getByLabel("Comment *", { exact: true }).fill("Draft for B");
    await press(p, "Add comment");
    await expect.poll(async () => (await log(p, "POST")).length).toBe(1);
    const sent = (await log(p, "POST"))[0].body as { data: Row };
    expect(sent.data).toMatchObject({ targetKind: "cue", targetId: "cue-b", body: "Draft for B" });
    await nav(p, "comment", A);
    await expect(p.getByLabel("Target *", { exact: true })).toHaveValue("cue-a");
    await expect(p.getByLabel("Comment *", { exact: true })).toHaveValue("Draft for A");
    expect((await log(p, "POST")).length).toBe(1); // A's text was never sent
  });
  it("a changed kind (task to comment, and back to a plain list) takes effect while mounted", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task" });
    await expect(p.getByRole("heading", { name: "New task", exact: true })).toBeVisible();
    await nav(p, "comment", A);
    await expect(p.getByRole("heading", { name: "New comment", exact: true })).toBeVisible();
    await expect(p.getByLabel("Target *", { exact: true })).toHaveValue("cue-a");
    await nav(p, "comment", null);
    await expect(p.locator("[data-target]")).toHaveCount(0);
    await expect(p.getByLabel("Target *", { exact: true })).toHaveValue("");
    await expect(p.getByLabel("Target *", { exact: true })).not.toHaveAttribute("readonly", "");
  });
  it("a sent attempt for A answering late does not clear B's form", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "comment", seed, target: A });
    await h(p, "mode.hold = 1");
    await p.getByLabel("Comment *", { exact: true }).fill("Sent for A");
    await press(p, "Add comment");
    await expect.poll(() => h<number>(p, "held()")).toBe(1);
    await nav(p, "comment", B);
    await expect(p.locator("[data-target-id]")).toHaveText("cue-b");
    await p.getByLabel("Comment *", { exact: true }).fill("Typing for B");
    await h(p, "release(0)");
    await expect(p.locator("[data-late-note]")).toContainText("Add comment");
    await expect(p.getByLabel("Comment *", { exact: true })).toHaveValue("Typing for B");
    expect(((await log(p, "POST"))[0].body as { data: Row }).data).toMatchObject({ targetId: "cue-a", body: "Sent for A" });
  });
});

describe("C05: actions follow what the person may do", () => {
  it("a read-only viewer can inspect but is offered nothing that would be refused, with plain reasons", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", role: "readonly", userId: "viewer-b", seed: [row("t1", "task", { title: "Existing task" })] });
    await expect(rowEl(p, "t1")).toBeVisible();
    await expect(p.getByRole("button", { name: "Add task", exact: true })).toBeDisabled();
    await expect(p.getByLabel("Task *", { exact: true })).toBeDisabled();
    await expect(p.locator("#create-why")).toContainText("can read task records but not add them");
    await expect(rowEl(p, "t1").getByRole("button", { name: "Remove", exact: true })).toBeDisabled();
    await expect(rowEl(p, "t1").locator("[data-why-cant]")).toContainText("can read task records but not change them");
    await expect(rowEl(p, "t1").getByRole("button", { name: /doing|blocked|done/ })).toHaveCount(0);
    await rowEl(p, "t1").locator("summary").click(); // the allowed data is still inspectable
    expect(await log(p, "DELETE")).toHaveLength(0);
  });
  it("creation follows each kind's own capability: a caller adds a task but not a technical document; an editor adds both", async (ctx) => {
    if (SKIP(ctx)) return;
    const c = await open({ kind: "task", role: "caller", userId: "viewer-b" });
    await expect(c.getByRole("button", { name: "Add task", exact: true })).toBeEnabled();
    await goKind(c, "tech_doc");
    await expect(c.getByRole("button", { name: "Add technical document", exact: true })).toBeDisabled();
    await expect(c.locator("#create-why")).toContainText("not add them");
    const e = await open({ kind: "tech_doc", role: "editor", userId: "manager-c" });
    await expect(e.getByRole("button", { name: "Add technical document", exact: true })).toBeEnabled();
    const s = await open({ kind: "comment", role: "specialist", userId: "viewer-b" });
    await expect(s.getByRole("button", { name: "Add comment", exact: true })).toBeEnabled();
  });
  it("moves and removal follow creator, manager and the named task owner", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = [row("mine", "task", { title: "Mine" }, { created_by: "viewer-b", created_by_name: "Viewer B" }), row("theirs", "task", { title: "Theirs" }), row("assigned", "task", { title: "Assigned to me", ownerUserId: "viewer-b" })];
    const p = await open({ kind: "task", role: "caller", userId: "viewer-b", seed });
    await expect(rowEl(p, "mine").getByRole("button", { name: "doing" })).toBeVisible();
    await expect(rowEl(p, "mine").getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
    await expect(rowEl(p, "assigned").getByRole("button", { name: "doing" })).toBeVisible(); // the named owner may move it
    await expect(rowEl(p, "theirs").getByRole("button", { name: "doing" })).toHaveCount(0);
    await expect(rowEl(p, "theirs").getByRole("button", { name: "Remove", exact: true })).toBeDisabled();
    await expect(rowEl(p, "theirs").locator("[data-why-cant]")).toContainText("Only the person who wrote this task");
    const m = await open({ kind: "task", role: "manager", userId: "manager-a", seed });
    for (const id of ["mine", "theirs", "assigned"]) await expect(rowEl(m, id).getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  });
  it("a personal offer or notification response stays available to the person it is for, even though they cannot write the kind", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = [row("o1", "assignment_offer", { person: "Viewer B", userId: "viewer-b", role: "Audio" }, { state: "offered" }), row("o2", "assignment_offer", { person: "Someone", userId: "other", role: "Audio" }, { state: "offered" })];
    const p = await open({ kind: "assignment_offer", role: "caller", userId: "viewer-b", seed });
    await expect(p.getByRole("button", { name: "Add assignment offer", exact: true })).toBeDisabled();
    await expect(rowEl(p, "o1").getByRole("button", { name: "Accept" })).toBeVisible();
    await expect(rowEl(p, "o1").getByRole("button", { name: "Decline" })).toBeVisible();
    await expect(rowEl(p, "o2").getByRole("button", { name: "Accept" })).toHaveCount(0);
    const n = await open({ kind: "notification", role: "caller", userId: "viewer-b", seed: [row("n1", "notification", { userId: "viewer-b", label: "Viewer B", title: "Cue moved", priority: "normal" }, { state: "delivered" })] });
    await expect(rowEl(n, "n1").getByRole("button", { name: "Mark read" })).toBeVisible();
  });
  it("Apply to cue is offered to someone who can edit the plan, not to a caller", async (ctx) => {
    if (SKIP(ctx)) return;
    const seed = [row("p1", "proposal", { cueId: "cue-1", field: "name", proposed: "New name" })];
    const c = await open({ kind: "proposal", role: "caller", userId: "viewer-b", seed });
    await expect(c.getByRole("button", { name: "Accept and apply to cue" })).toHaveCount(0);
    await expect(rowEl(c, "p1").locator("[data-why-cant]")).toContainText("edit the plan");
    const e = await open({ kind: "proposal", role: "editor", userId: "manager-c", seed });
    await expect(e.getByRole("button", { name: "Accept and apply to cue" })).toBeVisible();
  });
});

describe("C07: deliberate removal", () => {
  const seed = [row("t1", "task", { title: "Important task" }), row("t2", "task", { title: "Other task" })];
  const remove = (p: Page, id: string) => rowEl(p, id).getByRole("button", { name: "Remove", exact: true });
  it("Remove asks first, naming the exact record; Keep it and Escape send nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed });
    await remove(p, "t1").click();
    const dlg = p.getByRole("alertdialog");
    await expect(dlg).toContainText("Remove this task?");
    await expect(dlg.locator("[data-remove-target]")).toContainText("Important task");
    await expect(dlg.locator("[data-remove-target]")).toContainText("version 1");
    expect(await log(p, "DELETE")).toHaveLength(0);
    await dlg.getByRole("button", { name: "Keep it" }).click();
    await expect(dlg).toHaveCount(0);
    await remove(p, "t1").click();
    await p.keyboard.press("Escape");
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    expect(await log(p, "DELETE")).toHaveLength(0);
    await expect(rowEl(p, "t1")).toBeVisible();
  });
  it("confirming sends exactly one DELETE with the version; the row goes; it is not offered again while pending", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed });
    await remove(p, "t1").click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Remove it" }).click();
    await expect(rowEl(p, "t1")).toHaveCount(0);
    const dels = await log(p, "DELETE");
    expect(dels).toHaveLength(1);
    expect(dels[0].url).toMatch(/\/records\/t1\?version=1$/);
  });
  it("a pending deletion is not called cancelled; the dialog closed means it was sent; a late completion does not close a newer dialog", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed });
    await h(p, "mode.hold = 1");
    await remove(p, "t1").click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Remove it" }).click();
    await expect.poll(() => h<number>(p, "held()")).toBe(1);
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(remove(p, "t1")).toBeDisabled(); // no duplicate send
    await expect(p.locator("[data-mutation-notices]")).toBeVisible();
    expect(await p.locator("[data-records]").innerText()).not.toMatch(/cancel/i);
    await remove(p, "t2").click(); // a newer dialog, for another record
    await expect(p.getByRole("alertdialog")).toContainText("Other task");
    await h(p, "release(0)");
    await expect(rowEl(p, "t1")).toHaveCount(0);
    await expect(p.getByRole("alertdialog")).toContainText("Other task"); // still the newer dialog
    expect(await log(p, "DELETE")).toHaveLength(1);
  });
  it("an unknown outcome is reported as unknown, is never resent on its own, and keeps the text the person typed", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ kind: "task", seed }, undefined, true);
    await p.getByLabel("Task *", { exact: true }).fill("Typed while deleting");
    await h(p, "mode.lose = 1");
    await remove(p, "t1").click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Remove it" }).click();
    await expect(p.locator("[data-mutation-notices]")).toBeVisible();
    await p.clock.runFor(120_000);
    expect((await log(p, "DELETE")).length).toBe(1); // no automatic retry
    await expect(p.getByLabel("Task *", { exact: true })).toHaveValue("Typed while deleting");
    expect(await p.locator("[data-records]").innerText()).not.toMatch(/cancelled/i);
  });
});

/** Every text-bearing element and control must lie inside the viewport and inside its record's box, and nothing is clipped by its own box. */
async function containment(p: Page) {
  return p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad: string[] = [];
    const els = document.querySelectorAll("[data-records] :is(h1,h2,h3,p,li,span,label,button,a,dt,dd,summary,select,input,textarea,legend)");
    for (const el of Array.from(els)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (el.closest("[hidden]") || el.closest(".sr-only")) continue;
      const name = `${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 30)}`;
      if (r.left < -0.5 || r.right > vw + 0.5) bad.push(`outside viewport ${name} [${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
      const rec = el.closest("[data-record]");
      if (rec && rec !== el && r.right > rec.getBoundingClientRect().right + 1) bad.push(`outside record ${name}`);
      const s = getComputedStyle(el);
      if (s.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.tagName !== "TEXTAREA" && el.tagName !== "INPUT") bad.push(`clipped ${name}`);
      if (parseFloat(s.fontSize) < 11) bad.push(`small text ${name}`);
    }
    if (document.documentElement.scrollWidth > vw + 1) bad.push(`page scrolls sideways ${document.documentElement.scrollWidth} > ${vw}`);
    return bad;
  });
}
describe("C06: text containment at phone and laptop sizes, normal and enlarged text", () => {
  const LONG = "Z".repeat(130);
  const URL_LONG = `https://example.com/${"path".repeat(35)}.pdf`;
  const seed = [
    row("t1", "task", { title: `Task ${LONG}`, owner: LONG, targetKind: "cue", targetId: `cue-${LONG}` }, { created_by_name: LONG }),
    row("d1", "tech_doc", { title: `Doc ${LONG}`, version: LONG, url: URL_LONG }, { created_by_name: LONG }),
    row("c1", "prep_checklist", { role: LONG, items: [LONG, "short"] }, { created_by_name: LONG }),
    row("i1", "incident", { summary: `Incident ${LONG}`, at: "2026-11-06T11:00:00Z", severity: "minor", resolution: LONG, detail: LONG }, { created_by_name: LONG }),
    row("m1", "comment", { targetKind: "cue", targetId: "cue-a", body: LONG }, { created_by_name: LONG }),
  ];
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) for (const big of [false, true]) {
    it(`${w}x${hgt}${big ? " at 200% text" : ""}: rows, details, errors, notices, queue and the dialog stay inside`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ kind: "task", seed }, { width: w, height: hgt });
      if (big) await p.addStyleTag({ content: "html{font-size:200% !important}" });
      const all: string[] = [];
      for (const k of ["task", "tech_doc", "prep_checklist", "incident", "comment"]) {
        await goKind(p, k);
        await ready(p);
        for (const s of await p.locator("[data-record] summary").all()) await s.click();
        if (k === "task") { // a validation error, a queued note and a pending-answer notice, all with long text
          await p.getByLabel("Task *", { exact: true }).fill(" ");
          await p.locator("form button[type=submit]").first().click();
          await h(p, "mode.lose = 1");
          await p.getByLabel("Task *", { exact: true }).fill(LONG);
          await p.locator("form button[type=submit]").first().click();
          await p.waitForTimeout(400);
          await p.locator("[data-record=t1]").getByRole("button", { name: "Remove", exact: true }).click();
          all.push(...(await containment(p)).map((x) => `dialog: ${x}`));
          const box = await p.getByRole("alertdialog").boundingBox();
          if (box && (box.x < -0.5 || box.x + box.width > w + 0.5)) all.push("dialog outside viewport");
          await p.keyboard.press("Escape");
        }
        all.push(...(await containment(p)).map((x) => `${k}: ${x}`));
        if (k === "tech_doc") await shot(p, `coordinate-${w}x${hgt}${big ? "-200" : ""}-doc`);
      }
      expect(all).toEqual([]);
      expect(errorsOf.get(p)).toEqual([]);
    });
  }
});
