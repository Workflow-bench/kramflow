// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

// Batch 3 correction R2: the readiness workspace under (1) a screen that is out of date when a statement is sent and (2) deferred answers that
// finish after a newer draft exists. Actual components, StrictMode, real command logic over the in-memory model, disposable fixture transport.
// Not a database, RLS, realtime or multi-device proof.
const SHOTS = process.env.READINESS_SHOTS_DIR ?? "";
const FIXTURE = path.join(__dirname, "fixture.ts");
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-workspace.tsx"), FIXTURE);
  ({ browser, skipReason, dir } = prepared);
}, 120_000);
afterAll(async () => {
  await prepared?.close().catch(() => {});
});
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = U(9001);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
type Row = Record<string, unknown>;
const req = (n: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", kind: "resource", scope_level: "cue", scope_id: "c1", title: `Need ${n}`, quantity: 1, criticality: "critical", department: "Audio", owner_name: "Sam", owner_user_id: ME, details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null, ...o });
const asg = (n: number, reqN: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(reqN), label: "Mic 7", mode: "manual", call_version: 1, version: 1, created_at: ago(500), removed_at: null, ...o });

async function open(seed: Record<string, Row[]>, size = { width: 1024, height: 900 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[readiness-r2 pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ names: { [ME]: "Owen Owner" }, seed }))}`);
  await page.getByRole("tab", { name: /Overview/ }).waitFor();
  await page.getByRole("tab", { name: /^Requirements/ }).click();
  return page;
}
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const rows = <T = Row[]>(page: Page, table: string) => page.evaluate(`window.__h.rows(${JSON.stringify(table)})`) as Promise<T>;
const h = (page: Page, expr: string) => page.evaluate(`window.__h.${expr}`);
const card = (page: Page, n: number) => page.locator('[data-requirement="' + U(n) + '"]');
const openDlg = async (page: Page, n: number) => {
  await card(page, n).getByRole("button", { name: "Confirm or flag…" }).click();
  return page.getByRole("dialog");
};
const closeTracked = (page: Page) => page.getByRole("dialog").getByRole("button", { name: /^(Close \(it stays tracked\)|Cancel)$/ }).click();

describe("Batch 3 R2, mounted", () => {
  it("F1: the dialog was opened on Ana; another editor replaces her with Bo; the stale screen submits: refused, nothing recorded for Bo, and the dialog says why", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator" })], requirement_assignments: [asg(10, 1, { label: "Ana" })] });
    const dlg = await openDlg(page, 1);
    await dlg.getByLabel("Which step").selectOption("checked_in");
    await dlg.getByLabel("About").selectOption(U(10));
    await page.evaluate(`window.__h.mutate("requirement_assignments", "${U(10)}", { label: "Bo", version: 2 })`); // the replacement lands; this screen has not re-read
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(dlg).toContainText("is not who you were looking at");
    expect(await rows(page, "readiness_assertions")).toHaveLength(0);
    await shot(page, "b3r2-stale-view-refused-1024x900");
    await page.getByRole("dialog").getByRole("button", { name: /^Cancel$/ }).click();
    // after a re-read the card shows Bo as unconfirmed, and the old Ana dialog cannot have confirmed Bo
    await page.evaluate("window.__h.poke()");
    await expect(card(page, 1)).toContainText("Assigned, not confirmed");
    await expect(card(page, 1)).toContainText("Bo");
    await page.close();
  }, 60_000);

  it("F1: when a refresh lands under an OPEN dialog the change is shown, Confirm is disabled, and 'Look at the current version' re-baselines so the person confirms what is there now", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator" })], requirement_assignments: [asg(10, 1, { label: "Ana" })] });
    const dlg = await openDlg(page, 1);
    await dlg.getByLabel("Which step").selectOption("checked_in");
    await page.evaluate(`window.__h.mutate("requirement_assignments", "${U(10)}", { label: "Bo", version: 2 }); window.__h.poke()`);
    await expect(dlg.locator("[data-stale-view]")).toContainText("Who is assigned changed after you opened this (replaced: Bo)");
    await expect(dlg.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await dlg.getByRole("button", { name: "Look at the current version" }).click();
    await expect(dlg.locator("[data-stale-view]")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(card(page, 1)).toContainText("Ready");
    expect((await rows(page, "readiness_assertions"))).toHaveLength(1);
    await page.close();
  }, 60_000);

  it("F1: a whole-roster confirmation opened on one person does not confirm someone added meanwhile", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator", quantity: 2 })], requirement_assignments: [asg(10, 1, { label: "Ana" })] });
    const dlg = await openDlg(page, 1);
    await dlg.getByLabel("Which step").selectOption("checked_in");
    await page.evaluate(`window.__h.seed("requirement_assignments", [{ id: "${U(11)}", event_id: "event-1", requirement_id: "${U(1)}", label: "Cy", mode: "manual", call_version: 1, version: 1, created_at: new Date().toISOString(), removed_at: null }])`);
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(dlg).toContainText("The people assigned changed while you were looking (added: Cy)");
    expect(await rows(page, "readiness_assertions")).toHaveLength(0);
    await page.close();
  }, 60_000);

  it("F2: same requirement: A is sent, the dialog is closed, reopened as A', a NEWER reason is typed, then A is confirmed: A' keeps its reason", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1)], requirement_assignments: [asg(10, 1)] });
    await h(page, "post({ delayMs: 2500 })"); // the answer to A is deferred
    let dlg = await openDlg(page, 1);
    await dlg.getByLabel("Note (optional)").fill("FIRST");
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "pending");
    await closeTracked(page);
    dlg = await openDlg(page, 1);
    await expect(dlg.getByLabel("Note (optional)")).toHaveValue("FIRST"); // kept while the attempt is unresolved
    await dlg.getByLabel("Note (optional)").fill("NEWER UNSAVED REASON");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Ready", { timeout: 8000 }); // A was confirmed
    await expect(page.getByRole("dialog")).toBeVisible(); // A' is still open (token-based close)
    await expect(page.getByRole("dialog").getByLabel("Note (optional)")).toHaveValue("NEWER UNSAVED REASON");
    expect(await rows(page, "readiness_assertions")).toHaveLength(1);
    await shot(page, "b3r2-newer-draft-kept-1024x900");
    await page.close();
  }, 60_000);

  it("F2: the original draft, unchanged, is cleared when its own attempt is confirmed; edits made while it was pending are kept", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1), req(2)], requirement_assignments: [asg(10, 1), asg(11, 2)] });
    await h(page, "post({ delayMs: 2000 })");
    let dlg = await openDlg(page, 1);
    await dlg.getByLabel("Note (optional)").fill("ORIGINAL");
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await closeTracked(page);
    dlg = await openDlg(page, 1); // reopened with the SAME, unedited draft
    await expect(dlg.getByLabel("Note (optional)")).toHaveValue("ORIGINAL");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Ready", { timeout: 8000 });
    await closeTracked(page).catch(() => {});
    dlg = await openDlg(page, 1).catch(() => page.getByRole("dialog"));
    // the confirmed attempt's own draft is gone: nothing carried over into a new statement
    await expect(page.getByRole("dialog").getByLabel("Note (optional)")).toHaveValue("");
    await page.getByRole("dialog").getByRole("button", { name: /^Cancel$/ }).click();
    // edits made WHILE pending are kept
    await h(page, "post({ delayMs: 2000 })");
    const dlg2 = await openDlg(page, 2);
    await dlg2.getByLabel("Note (optional)").fill("SENT");
    await dlg2.getByRole("button", { name: "Confirm", exact: true }).click();
    await dlg2.getByLabel("Note (optional)").fill("SENT plus an edit while pending");
    await expect(page.locator('[data-requirement="' + U(2) + '"]')).toContainText("Ready", { timeout: 8000 });
    await openDlg(page, 2).catch(() => {});
    await expect(page.getByRole("dialog").getByLabel("Note (optional)")).toHaveValue("SENT plus an edit while pending");
    await page.close();
  }, 90_000);

  it("F2: a DIFFERENT requirement's draft is untouched when another requirement's attempt is confirmed", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1), req(2)], requirement_assignments: [asg(10, 1), asg(11, 2)] });
    await h(page, "post({ delayMs: 2500 })");
    let dlg = await openDlg(page, 1);
    await dlg.getByLabel("Note (optional)").fill("for need 1");
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await closeTracked(page);
    dlg = await openDlg(page, 2);
    await dlg.getByLabel("Note (optional)").fill("DRAFT FOR NEED 2");
    await expect(page.locator('[data-requirement="' + U(1) + '"]')).toContainText("Ready", { timeout: 8000 });
    await expect(page.getByRole("dialog").getByLabel("Note (optional)")).toHaveValue("DRAFT FOR NEED 2");
    await page.close();
  }, 60_000);

  it("F2: success that arrives AFTER the deadline (unknown first) clears only the revision that was sent; a draft typed in between survives", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1)], requirement_assignments: [asg(10, 1)] });
    await h(page, "post({ delayMs: 17500 })"); // committed at once, answered after the 15 s deadline
    const dlg = await openDlg(page, 1);
    await dlg.getByLabel("Note (optional)").fill("SENT BEFORE THE DEADLINE");
    await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "unknown", { timeout: 20_000 });
    await expect(dlg.getByLabel("Note (optional)")).toHaveValue("SENT BEFORE THE DEADLINE"); // unknown: draft stays
    await dlg.getByLabel("Note (optional)").fill("TYPED WHILE UNKNOWN");
    await expect(page.locator("[data-mutation-attempt]").first()).toHaveAttribute("data-phase", "done", { timeout: 15_000 }); // the late answer confirmed it
    await expect(page.getByRole("dialog").getByLabel("Note (optional)")).toHaveValue("TYPED WHILE UNKNOWN");
    expect(await rows(page, "readiness_assertions")).toHaveLength(1);
    await page.close();
  }, 90_000);

  it("R3: an EXCEPTION typed on a reviewed roster (Ana) is refused when Bo was added meanwhile: the typed reason stays, the need still blocks, and accepting the updated view needs an explicit re-baseline", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ requirements: [req(1, { kind: "role", scope_level: "event", scope_id: null, title: "Camera operator" })], requirement_assignments: [asg(10, 1, { label: "Ana" })] });
    const dlg = await openDlg(page, 1);
    await dlg.getByLabel("Accept this as a known exception").check();
    await dlg.getByLabel("Why is this accepted?").fill("Proceed with the roster I reviewed: Ana");
    await page.evaluate(`window.__h.seed("requirement_assignments", [{ id: "${U(11)}", event_id: "event-1", requirement_id: "${U(1)}", label: "Unseen Bo", mode: "manual", call_version: 1, version: 1, created_at: new Date().toISOString(), removed_at: null }])`);
    await dlg.getByRole("button", { name: "Accept the exception" }).click();
    await expect(dlg).toContainText("The people assigned changed");
    await expect(dlg).toContainText("Unseen Bo");
    expect(await rows(page, "readiness_assertions")).toHaveLength(0);
    await expect(dlg.getByLabel("Why is this accepted?")).toHaveValue("Proceed with the roster I reviewed: Ana"); // typed reason retained
    await expect(dlg.getByRole("button", { name: "Accept the exception" })).toBeDisabled(); // not re-sent from the old view
    await shot(page, "b3r3-stale-exception-refused-1024x900");
    await dlg.getByRole("button", { name: "Look at the current version" }).click(); // explicit re-baseline
    await expect(dlg.getByLabel("Why is this accepted?")).toHaveValue("Proceed with the roster I reviewed: Ana");
    await expect(dlg.getByRole("button", { name: "Accept the exception" })).toBeEnabled();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard" }).click(); // typed text: leaving asks first (use-form-draft)
    await page.getByRole("tab", { name: /^Overview/ }).click();
    await expect(page.locator("[data-summary]")).toContainText("1 blocking"); // nothing was accepted by the refused attempt
    await page.getByRole("tab", { name: /^Requirements/ }).click();
    const dlg2 = await openDlg(page, 1);
    await dlg2.getByLabel("Accept this as a known exception").check();
    await dlg2.getByLabel("Why is this accepted?").fill("Proceed with Ana and Bo");
    await dlg2.getByRole("button", { name: "Accept the exception" }).click();
    await expect(card(page, 1)).toContainText("Accepted exception");
    await expect(card(page, 1)).toContainText("Underlying state: Assigned, not confirmed");
    expect(await rows(page, "readiness_assertions")).toHaveLength(1);
    await page.close();
  }, 60_000);
});
