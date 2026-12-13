// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { EMERGENCY_PRESETS } from "@/lib/display-engine/types";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Remote R01–R08, mounted: the ACTUAL Remote page, real live store, command client and authority hook in real Chromium, with controlled transports (live commands answered by hand, broadcast
// answers, /runs). Fixture evidence only: no database, RLS, display delivery or live account is involved.
const SHOTS = process.env.RM_SHOTS_DIR ?? "";
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry.tsx"), path.join(__dirname, "../run-authority/fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); }, 60_000);
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11";
const iso = () => new Date().toISOString();
const held = (order = 2, extra: Record<string, unknown> = {}) => ({ controller_id: ME, controller_claimed_at: iso(), progress_by_session: { "session-a": { currentOrder: order, startedAt: iso() } }, ...extra });
const authorityFor = (controllerId: string | null, claimedAt: string | null, extra: Record<string, unknown> = {}) => ({ ok: true, serverNow: iso(), controllerId, claimedAt, version: 20, holder: null, request: null, capabilities: { claim: true }, ...extra });
const errorsOf = new WeakMap<Page, string[]>();
async function open(cfg: Record<string, unknown> = {}, size = { width: 390, height: 844 }, zoom = 100, clock = false): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  if (clock) await page.clock.install();
  const errs: string[] = []; errorsOf.set(page, errs);
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ row: held(), authority: authorityFor(ME, iso()), ...cfg }))}`);
  await page.locator("main").waitFor();
  if (zoom !== 100) await page.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
  return page;
}
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const w = <T = unknown>(p: Page, e: string) => p.evaluate(`window.${e}`) as Promise<T>;
type Call = { url: string; method: string; body: Record<string, any> | null }; // eslint-disable-line @typescript-eslint/no-explicit-any
const patches = async (p: Page) => (await h<Call[]>(p, "calls()")).filter((c) => c.method === "PATCH");
const reply = (p: Page, i: number, status: number, body: unknown) => p.evaluate(`window.__h.json(${i}, ${status}, ${JSON.stringify(body)})`);
const next = (p: Page) => p.getByRole("button", { name: /^Next cue/ });
const btn = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const notesBox = (p: Page) => p.getByLabel("Stage notes", { exact: true });
const bcasts = (p: Page) => w<unknown[]>(p, "__remoteBroadcasts");
const advanceTo = (p: Page, order: number) => h(p, `push({progress_by_session:{'session-a':{currentOrder:${order},startedAt:new Date().toISOString()}}})`);
const shot = async (p: Page, n: string) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${n}.png`) }); };

describe("R02: a note stays with the cue it was opened for", () => {
  it("opened on Cue 2, live moves to Cue 3: the panel names Cue 2 (and that Cue 3 is live), Save sends exactly Cue 2's id and text, and only the answer closes it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await expect(p.locator("[data-notes-target]")).toContainText("Cue 2");
    await notesBox(p).fill("Cue 2 private staging draft");
    await advanceTo(p, 3);
    await expect(p.locator("[data-notes-target]")).toContainText("Cue 2");
    await expect(p.locator("[data-notes-elsewhere]")).toContainText("Cue 3 is live now");
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    const body = (await patches(p))[0].body!;
    expect(body).toMatchObject({ action: "setNotes", programId: "p2", notes: "Cue 2 private staging draft" });
    await expect(notesBox(p)).toHaveValue("Cue 2 private staging draft"); // not closed before the answer
    await expect(p.getByRole("button", { name: "Save notes" })).toBeDisabled(); // no duplicate send
    await reply(p, 0, 200, { ok: true, state: await h(p, "row()") });
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    expect(await patches(p)).toHaveLength(1);
    expect(errorsOf.get(p)).toEqual([]);
  });
});

describe("R02b: an unavailable target needs review, never a silent retarget", () => {
  it("the cue the note was opened for is removed from the plan: nothing is sent, the text stays, the person is told", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await notesBox(p).fill("Text for a cue that goes away");
    await p.evaluate(() => { const s = (window as any).__sessionsRef[0]; s.items = s.items.filter((i: any) => i.id !== "p2"); }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await advanceTo(p, 3);
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect(p.locator("[data-panel-msg]")).toContainText("isn't in the plan any more");
    await expect(notesBox(p)).toHaveValue("Text for a cue that goes away");
    expect(await patches(p)).toHaveLength(0);
  });
});

describe("R03: drafts are protected, attempts are bounded, answers never clobber newer work", () => {
  it("pristine panels close at once; typed text asks first (Escape, X, another panel, Back to Console) and keeps it on 'Keep editing'", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await p.keyboard.press("Escape");
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await btn(p, "Notes").click();
    await notesBox(p).fill("Typed note");
    await p.keyboard.press("Escape");
    await expect(p.getByRole("alertdialog")).toContainText("Discard what you typed?");
    await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(notesBox(p)).toHaveValue("Typed note");
    await p.getByRole("button", { name: "Close" }).click();
    await expect(p.getByRole("alertdialog")).toBeVisible();
    await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await btn(p, "Alert").click();
    await expect(p.getByRole("alertdialog")).toBeVisible();
    await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(notesBox(p)).toHaveValue("Typed note");
    await p.getByRole("link", { name: "Back to Console" }).click();
    await expect(p.getByRole("alertdialog")).toBeVisible();
    await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0);
    await expect(notesBox(p)).toHaveValue("Typed note");
    await btn(p, "Alert").click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
    await expect(p.locator('[data-quick-panel="alert"]')).toBeVisible();
    expect(await patches(p)).toHaveLength(0);
  });
  it("a definite refusal, a lost answer and a timeout keep the exact text; nothing is resent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await notesBox(p).fill("Refused text");
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await reply(p, 0, 403, { ok: false });
    await expect(p.locator("[data-panel-msg]")).toContainText("Your text is kept");
    await expect(notesBox(p)).toHaveValue("Refused text");
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(2);
    await p.evaluate("window.__h.reject(1)");
    await expect(p.locator("[data-panel-msg]")).toContainText("Not sure this saved");
    await expect(notesBox(p)).toHaveValue("Refused text");
    await p.waitForTimeout(300);
    expect(await patches(p)).toHaveLength(2); // the second press was the person's, never automatic
  });
  it("text typed while a save is in flight survives the older answer; the older answer never closes a newer panel", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await notesBox(p).fill("first");
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await notesBox(p).fill("first and newer");
    await reply(p, 0, 200, { ok: true, state: await h(p, "row()") });
    await expect(p.locator("[data-panel-msg]")).toContainText("What you typed since is kept");
    await expect(notesBox(p)).toHaveValue("first and newer");
    expect(await patches(p)).toHaveLength(1);
  });
  it("alert: sent text clears only on the answer; a refusal keeps it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Alert").click();
    const box = p.getByLabel("Alert message", { exact: true });
    await box.fill("Drama team to stage left");
    await p.getByRole("button", { name: "Send alert" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    expect((await patches(p))[0].body).toMatchObject({ action: "setAlert", alert: { message: "Drama team to stage left" } });
    await expect(box).toHaveValue("Drama team to stage left");
    await reply(p, 0, 403, { ok: false });
    await expect(p.locator("[data-panel-msg]")).toContainText("Your text is kept");
    await expect(box).toHaveValue("Drama team to stage left");
  });
});

describe("F1: the discard question tells the truth about what may have been sent", () => {
  const dlg = (p: Page) => p.getByRole("alertdialog");
  const MAY = "may have gone through";
  const sendNote = async (p: Page, text = "AMBIGUOUS NOTE") => { await btn(p, "Notes").click(); await notesBox(p).fill(text); await p.getByRole("button", { name: "Save notes" }).click(); await expect.poll(async () => (await patches(p)).length).toBe(1); };
  const escapeAndRead = async (p: Page) => { await p.getByLabel(/Stage notes|Alert message/).first().focus(); await p.keyboard.press("Escape"); await expect(dlg(p)).toContainText("Discard what you typed?"); return dlg(p).innerText(); };
  it("notes: a lost answer keeps 'may have gone through' through the question, through newer typing, and after Discard the unresolved notice stays; nothing is resent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await sendNote(p);
    await p.evaluate("window.__h.reject(0)");
    await expect(p.locator("[data-unresolved-command]")).toContainText("may or may not");
    let t = await escapeAndRead(p);
    expect(t).toContain(MAY); expect(t).toContain("cannot cancel or undo"); expect(t).not.toContain("Nothing has been sent");
    await dlg(p).getByRole("button", { name: "Keep editing" }).click();
    await expect(dlg(p)).toHaveCount(0);
    await expect(notesBox(p)).toHaveValue("AMBIGUOUS NOTE"); // exact text kept
    await notesBox(p).fill("AMBIGUOUS NOTE plus newer typing"); // newer typing does not forget the uncertainty
    t = await escapeAndRead(p);
    expect(t).toContain(MAY); expect(t).not.toContain("Nothing has been sent");
    await dlg(p).getByRole("button", { name: "Discard" }).click();
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    await expect(p.locator("[data-unresolved-command]")).toContainText("may or may not"); // the unresolved record stays visible after discard
    expect(await patches(p)).toHaveLength(1);
  });
  it("notes: a timed-out and a not-understood answer are uncertain too", async (ctx) => {
    if (SKIP(ctx)) return;
    const a = await open({}, undefined, 100, true);
    await sendNote(a);
    await a.clock.runFor(70_000);
    await expect(a.locator("[data-unresolved-command]")).toBeVisible();
    expect(await escapeAndRead(a)).toContain(MAY);
    const b = await open();
    await sendNote(b);
    await reply(b, 0, 200, { not: "the success envelope" });
    await expect(b.locator("[data-unresolved-command], [data-panel-msg]").first()).toBeVisible();
    await b.waitForTimeout(200);
    const t = await escapeAndRead(b);
    expect(t).toContain(MAY);
  });
  it("alert: a lost answer is remembered the same way", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Alert").click();
    await p.getByLabel("Alert message", { exact: true }).fill("Stage left now");
    await p.getByRole("button", { name: "Send alert" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await p.evaluate("window.__h.reject(0)");
    await expect(p.locator("[data-unresolved-command]")).toContainText("may or may not");
    await p.getByLabel("Alert message", { exact: true }).fill("Stage left now, please");
    const t = await escapeAndRead(p);
    expect(t).toContain(MAY); expect(t).not.toContain("Nothing has been sent");
    await dlg(p).getByRole("button", { name: "Discard" }).click();
    await expect(p.locator("[data-unresolved-command]")).toBeVisible();
    expect(await patches(p)).toHaveLength(1);
  });
  it("controls: never-sent text and a CLEAR refusal keep the plain 'Nothing has been sent' wording", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await btn(p, "Notes").click();
    await notesBox(p).fill("never sent");
    expect(await escapeAndRead(p)).toContain("Nothing has been sent");
    await dlg(p).getByRole("button", { name: "Keep editing" }).click();
    await expect(dlg(p)).toHaveCount(0);
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await reply(p, 0, 403, { ok: false });
    await expect(p.locator("[data-panel-msg]")).toContainText("no longer have permission");
    const t = await escapeAndRead(p);
    expect(t).toContain("Nothing has been sent"); expect(t).not.toContain(MAY);
  });
  it("an unknown first attempt followed by a clear refusal of a retry still counts as possibly sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await sendNote(p);
    await p.evaluate("window.__h.reject(0)");
    await expect(p.locator("[data-panel-msg]")).toContainText("Not sure");
    await p.getByRole("button", { name: "Save notes" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(2);
    await reply(p, 1, 403, { ok: false });
    await expect(p.locator("[data-panel-msg]")).toContainText("no longer have permission");
    expect(await escapeAndRead(p)).toContain(MAY);
  });
});

describe("F2: broadcast tracking belongs to the account and event that started it", () => {
  const send = async (p: Page, text: string) => { await btn(p, "Broadcast").click(); await p.getByLabel("Broadcast message", { exact: true }).fill(text); await p.getByRole("button", { name: "Send broadcast" }).click(); };
  const user = (p: Page, id: string | null) => p.evaluate((x) => (window as any).__setUser(x), id); // eslint-disable-line @typescript-eslint/no-explicit-any
  const accept = (p: Page, i = 0) => p.evaluate((n) => (window as any).__bheld[n](new Response(JSON.stringify({ ok: true, broadcast: { id: "late" } }), { status: 200 })), i); // eslint-disable-line @typescript-eslint/no-explicit-any
  const open3 = (mode: string) => open({ userId: "alice", broadcastMode: mode }, undefined, 100, true);
  const SAVED = /saved by the server/;
  it("Alice's unknown broadcast is gone for Bob at once: no title, no Check, no Stop tracking; Bob can send the same text (not blocked by Alice's lock)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open3("lost");
    await send(p, "ALICE PRIVATE BROADCAST");
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toContainText("ALICE PRIVATE BROADCAST");
    await user(p, "bob");
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    expect(await p.locator("main").innerText()).not.toContain("ALICE PRIVATE BROADCAST");
    await expect(p.getByRole("button", { name: "Stop tracking this send" })).toHaveCount(0);
    await send(p, "ALICE PRIVATE BROADCAST");
    expect(await bcasts(p)).toHaveLength(2); // Bob's own send is not blocked by Alice's unresolved one
    await p.clock.runFor(30_000);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toHaveCount(1);
  });
  for (const outcome of ["accepted", "refused"]) it(`Alice's pending broadcast, then Bob: a late ${outcome} answer is silent (no toast, nothing changes for Bob)`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open3("hold");
    await send(p, "ALICE PENDING");
    await expect.poll(async () => (await w<number>(p, "__bheld.length"))).toBe(1);
    await user(p, "bob");
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    if (outcome === "accepted") await accept(p); else await p.evaluate(() => (window as any).__bheld[0](new Response(JSON.stringify({ ok: false }), { status: 403 }))); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.waitForTimeout(200);
    expect(await p.locator("body").innerText()).not.toMatch(SAVED);
    expect(await p.locator("body").innerText()).not.toMatch(/did not accept|refused a broadcast/);
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("a newer Bob attempt with the same signature is untouched by Alice's late completion", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open3("hold");
    await send(p, "SAME TEXT");
    await expect.poll(async () => (await w<number>(p, "__bheld.length"))).toBe(1);
    await user(p, "bob");
    await send(p, "SAME TEXT");
    await expect.poll(async () => (await w<number>(p, "__bheld.length"))).toBe(2);
    await p.clock.runFor(16_000);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toHaveCount(1); // Bob's, unresolved
    await accept(p, 0); // Alice's old answer arrives
    await p.waitForTimeout(200);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toHaveCount(1); // still Bob's unresolved attempt
    expect(await p.locator("body").innerText()).not.toMatch(SAVED);
    await expect(p.getByLabel("Broadcast message", { exact: true })).toHaveValue("SAME TEXT");
    await expect(p.getByRole("button", { name: "Send broadcast" })).toBeDisabled(); // Bob's no-replay lock still holds
    expect(await bcasts(p)).toHaveLength(2);
    await accept(p, 1); // Bob's own late answer settles his own attempt
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await expect(p.getByText(/confirmed as saved by the server/)).toBeVisible();
  });
  it("an event change and a true unmount also make old completions silent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open3("hold");
    await send(p, "EVENT ONE");
    await expect.poll(async () => (await w<number>(p, "__bheld.length"))).toBe(1);
    await p.evaluate(() => (window as any).__setEvent("event-2")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await accept(p);
    await p.waitForTimeout(200);
    expect(await p.locator("body").innerText()).not.toMatch(SAVED);
    const q = await open3("hold");
    await send(q, "BEFORE UNMOUNT");
    await expect.poll(async () => (await w<number>(q, "__bheld.length"))).toBe(1);
    await q.evaluate(() => (window as any).__unmount()); // eslint-disable-line @typescript-eslint/no-explicit-any
    await accept(q);
    await q.waitForTimeout(200);
    expect(errorsOf.get(q)).toEqual([]);
    expect(await q.locator("body").innerText()).not.toMatch(SAVED);
  });
  it("positive controls in the SAME context: a pending answer settles normally; a late one after the wait settles the unknown attempt", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open3("hold");
    await send(p, "SAME CONTEXT");
    await expect.poll(async () => (await w<number>(p, "__bheld.length"))).toBe(1);
    await accept(p);
    await expect(p.getByText(SAVED).first()).toBeVisible();
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
  });
});

describe("R04: broadcast outcomes are frozen, validated and never replayed", () => {
  const open2 = (mode: string, clock = false) => open({ broadcastMode: mode }, undefined, 100, clock);
  const send = async (p: Page, text = "Please clear the aisle") => { await btn(p, "Broadcast").click(); await p.getByLabel("Broadcast message", { exact: true }).fill(text); await p.getByRole("button", { name: "Send broadcast" }).click(); };
  const emergency = async (p: Page) => { await btn(p, "Broadcast").click(); await p.getByRole("button", { name: EMERGENCY_FIRST, exact: true }).click(); await p.getByRole("alertdialog").getByRole("button", { name: "Send Emergency" }).click(); };
  const EMERGENCY_FIRST = EMERGENCY_PRESETS[0].label;
  it("valid success: server acceptance only (not delivery); draft cleared; one send", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open2("ok");
    await send(p);
    await expect(p.getByText(/saved by the server/).first()).toBeVisible();
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    expect(await bcasts(p)).toHaveLength(1);
  });
  for (const mode of ["corrupt", "empty", "partial", "lost", "500", "hangBody"]) it(`normal broadcast, answer "${mode}": unknown (never success), text kept, no replay, a repeat is blocked`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open2(mode, true);
    await send(p);
    await p.clock.runFor(30_000);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toContainText("Not sure");
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toContainText("do not repeat it");
    expect(await p.locator("main").innerText()).not.toMatch(/saved by the server/);
    expect(await p.locator("main").innerText()).not.toMatch(/Try again immediately/i);
    await expect(p.getByLabel("Broadcast message", { exact: true })).toHaveValue("Please clear the aisle");
    await expect(p.getByRole("button", { name: "Send broadcast" })).toBeDisabled();
    expect(await bcasts(p)).toHaveLength(1);
  });
  it("a definite refusal: nothing was sent, text kept, may be sent again by choice", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open2("403");
    await send(p);
    await expect(p.locator("[data-panel-msg]")).toContainText("did not accept");
    await expect(p.getByLabel("Broadcast message", { exact: true })).toHaveValue("Please clear the aisle");
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await w(p, "__bmode = 'ok'");
    await p.getByRole("button", { name: "Send broadcast" }).click();
    await expect(p.locator("[data-quick-panel]")).toHaveCount(0);
    expect(await bcasts(p)).toHaveLength(2);
  });
  it("emergency lost answer: no success toast, no 'try again immediately', the same emergency is not sent again, a different one still can be; explicit warned stop-tracking then allows a repeat", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open2("lost", true);
    await emergency(p);
    await p.clock.runFor(30_000);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toContainText("emergency broadcast");
    expect(await p.locator("main").innerText()).not.toMatch(/Emergency broadcast sent|Try again immediately/i);
    expect(await bcasts(p)).toHaveLength(1);
    await p.getByRole("button", { name: EMERGENCY_FIRST, exact: true }).first().click();
    await expect(p.getByRole("alertdialog")).toHaveCount(0); // not even offered again
    expect(await bcasts(p)).toHaveLength(1);
    await p.getByRole("button", { name: "Stop tracking this send" }).click();
    await expect(p.locator("[data-broadcast-attempt]")).toContainText("may be shown twice");
    await p.getByRole("button", { name: "Stop tracking anyway" }).click();
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await w(p, "__bmode = 'ok'");
    await p.getByRole("button", { name: EMERGENCY_FIRST, exact: true }).first().click();
    await p.getByRole("alertdialog").getByRole("button", { name: "Send Emergency" }).click();
    await expect.poll(async () => (await bcasts(p)).length).toBe(2);
  });
  it("same-turn double confirm sends once; a late valid answer settles the unknown attempt as server acceptance", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open2("hold", true);
    await btn(p, "Broadcast").click();
    await p.getByRole("button", { name: EMERGENCY_FIRST, exact: true }).first().click();
    const confirm = p.getByRole("alertdialog").getByRole("button", { name: "Send Emergency" });
    await confirm.dblclick({ force: true }).catch(() => {});
    expect(await bcasts(p)).toHaveLength(1);
    await p.clock.runFor(16_000);
    await expect(p.locator('[data-broadcast-attempt="unknown"]')).toBeVisible();
    await p.evaluate(() => (window as any).__bheld[0](new Response(JSON.stringify({ ok: true, broadcast: { id: "late" } }), { status: 200 }))); // eslint-disable-line @typescript-eslint/no-explicit-any
    await expect(p.locator("[data-broadcast-attempt]")).toHaveCount(0);
    await expect(p.getByText(/now been confirmed as saved by the server/)).toBeVisible();
    expect(await bcasts(p)).toHaveLength(1);
  });
});

describe("R01: capability truth", () => {
  const caller = { role: "viewer", caps: ["live.call", "live.observe"] };
  it("a caller (live.call) may Next, Hold, Previous, alert and note; may not Jump, start/finish or broadcast; Next sends the real payload", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(caller);
    await expect(next(p)).toBeEnabled();
    await expect(btn(p, "Hold")).toBeEnabled();
    await expect(btn(p, "Previous")).toBeEnabled();
    await expect(btn(p, "Alert")).toBeEnabled();
    await expect(btn(p, "Notes")).toBeEnabled();
    await expect(btn(p, "Jump")).toBeDisabled();
    await expect(btn(p, "Broadcast")).toBeDisabled();
    await expect(btn(p, "Mark Speaker Ready")).toBeDisabled();
    await next(p).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    expect((await patches(p))[0].body).toMatchObject({ action: "next" });
    const q = await open({ ...caller, row: held(4) });
    await expect(btn(q, "Finish Session")).toBeDisabled();
  });
  it("a controller (live.control + live.call) may Jump and Start; a viewer with no grants can do nothing and is told what is missing", async (ctx) => {
    if (SKIP(ctx)) return;
    const c = await open({ role: "viewer", caps: ["live.call", "live.control", "live.observe"] });
    await expect(btn(c, "Jump")).toBeEnabled();
    await expect(btn(c, "Broadcast")).toBeDisabled(); // genuinely owner-only
    const v = await open({ role: "viewer", caps: ["live.observe"] });
    for (const n of ["Hold", "Previous", "Alert", "Notes", "Jump", "Broadcast"]) await expect(btn(v, n)).toBeDisabled();
    await expect(next(v)).toBeDisabled();
    const s = await open({ role: "viewer", caps: ["live.control", "live.observe"], row: { ...held(), progress_by_session: { "session-a": { currentOrder: null, startedAt: null } } } });
    await expect(btn(s, "Start")).toBeEnabled();
  });
  it("a show-scoped grant reaches its show only; switching session needs control on BOTH shows", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ role: "viewer", caps: [], byShow: { "session-a": ["live.call"] } });
    await expect(next(p)).toBeEnabled();
    const q = await open({ role: "viewer", two: true, caps: [], byShow: { "session-a": ["live.control"], "session-b": ["live.control"] } });
    await expect(q.getByRole("button", { name: /Afternoon/ })).toBeEnabled();
    const r = await open({ role: "viewer", two: true, caps: [], byShow: { "session-a": ["live.control"] } });
    await expect(r.getByRole("button", { name: /Afternoon/ })).toBeDisabled();
  });
  it("the owner is unchanged: everything is enabled", async (ctx) => {
    if (SKIP(ctx)) return;
    const o = await open({ role: "owner" });
    for (const n of ["Hold", "Previous", "Alert", "Notes", "Jump", "Broadcast"]) await expect(btn(o, n)).toBeEnabled();
  });
});

describe("R05: finished state keeps its promised recovery", () => {
  it("after an accepted Finish response, 'Back to the last cue' sends Previous (lease-checked, same payload as Previous); never a restart", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ row: held(4) });
    await btn(p, "Finish Session").click();
    await expect(p.getByRole("alertdialog")).toContainText("Back to the last cue stays available");
    await p.getByRole("alertdialog").getByRole("button", { name: "Finish Session" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await advanceTo(p, 5);
    await reply(p, 0, 200, { ok: true, state: await h(p, "row()") });
    await expect(p.locator("[data-finished]")).toBeVisible();
    const back = btn(p, "Back to the last cue");
    await expect(back).toBeEnabled();
    await back.click();
    await expect.poll(async () => (await patches(p)).length).toBe(2);
    expect((await patches(p))[1].body).toMatchObject({ action: "previous", minOrder: 1 });
    expect((await patches(p)).some((c) => c.body?.action === "start" || c.body?.action === "reset")).toBe(false);
  });
  it("it needs the call permission and the lease", async (ctx) => {
    if (SKIP(ctx)) return;
    const v = await open({ role: "viewer", caps: ["live.observe"], row: held(5) });
    await expect(btn(v, "Back to the last cue")).toBeDisabled();
    const n = await open({ row: held(5, { controller_id: null, controller_claimed_at: null }), authority: authorityFor(null, null) });
    await btn(n, "Back to the last cue").click();
    await expect(n.getByText("Take control first")).toBeVisible();
    expect(await patches(n)).toHaveLength(0);
  });
});

describe("R06: session and plan recovery", () => {
  it("a session switch whose answer is lost after the server applied it is reported as unknown, never as a refusal to retry; nothing is resent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ two: true, row: { ...held(), progress_by_session: {} } });
    await p.locator("[data-session-chips] button", { hasText: "Afternoon" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    expect((await patches(p))[0].body).toMatchObject({ action: "selectSession", sessionId: "session-b" });
    // The server commits, then the answer is lost on the way back.
    await h(p, "push({active_session_id:'session-b'})");
    await h(p, "reject(0)");
    await expect(p.getByText("Not sure the session switched")).toBeVisible();
    await expect(p.locator("[data-unresolved-command]")).toContainText("Switch session may or may not have gone through");
    await expect(p.getByText("Couldn't switch session. Try again.")).toHaveCount(0);
    await p.waitForTimeout(500);
    expect(await patches(p)).toHaveLength(1); // not resent by itself
    await shot(p, "remote-switch-unknown");
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("a session switch the server clearly refused says so and leaves no unknown notice", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ two: true, row: { ...held(), progress_by_session: {} } });
    await p.locator("[data-session-chips] button", { hasText: "Afternoon" }).click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    await reply(p, 0, 404, { ok: false, error: "Session not found" });
    await expect(p.getByText("Couldn't switch session. Try again.")).toBeVisible();
    await expect(p.locator("[data-unresolved-command]")).toHaveCount(0);
    await expect(p.getByText("Not sure the session switched")).toHaveCount(0);
    expect(await patches(p)).toHaveLength(1);
  });
  it("a current session that cannot be read, with others available: message, selector, a way back; nothing is switched by itself", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ row: { ...held(), active_session_id: "gone-session" } });
    await expect(p.locator("[data-session-unavailable]")).toContainText("can't be read from here");
    await expect(p.getByRole("link", { name: "Back to Console" })).toBeVisible();
    await expect(p.locator("[data-session-chips] button").first()).toBeVisible();
    await expect(p.getByRole("button", { name: "Log out" })).toBeVisible();
    await p.waitForTimeout(300);
    expect(await patches(p)).toHaveLength(0);
    await p.locator("[data-session-chips] button").first().click();
    await expect.poll(async () => (await patches(p)).length).toBe(1);
    expect((await patches(p))[0].body).toMatchObject({ action: "selectSession", sessionId: "session-a" });
  });
  it("a failed first plan read is an error with Try again, not 'no sessions'; recovery shows the genuinely-empty state; loading is its own state", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ empty: true, planError: "Plan service unavailable" });
    await expect(p.locator("[data-plan-error]").first()).toContainText("Plan service unavailable");
    await expect(p.locator("main")).not.toContainText("No sessions yet");
    await expect(p.getByRole("link", { name: "Back to Console" })).toBeVisible();
    await p.evaluate(() => { (window as any).__cfg.planError = null; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-no-sessions]")).toContainText("No sessions yet");
    expect(await w(p, "__refetches")).toBe(1);
    const l = await open({ sessionsLoading: true, empty: true });
    await expect(l.getByText("Loading sessions…")).toBeVisible();
  });
  it("a failed refresh with a last-good plan keeps the controls and says the plan may be out of date", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ planError: "Plan service unavailable" });
    await expect(p.locator("[data-plan-stale]")).toContainText("may be out of date");
    await expect(next(p)).toBeEnabled();
  });
});

describe("R07: a stand-alone Remote learns the run it drives", () => {
  const RUN = "00000000-0000-4000-8000-000000000099", RUN2 = "00000000-0000-4000-8000-0000000000aa";
  const pressNext = async (p: Page, n: number) => { await next(p).click(); await expect.poll(async () => (await patches(p)).length).toBe(n); return (await patches(p))[n - 1].body!; };
  it("an enabled run is read on load and Next carries its id; a changed run is picked up; no run / disabled sends none", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ runId: RUN }, undefined, 100, true);
    await p.clock.runFor(100);
    const b1 = await pressNext(p, 1);
    expect(b1.expected).toMatchObject({ runId: RUN });
    await reply(p, 0, 200, { ok: true, state: await h(p, "row()") });
    await p.evaluate((id) => { (window as any).__runsMode = id; }, RUN2); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.clock.runFor(16_000);
    await p.waitForTimeout(100);
    const b2 = await pressNext(p, 2);
    expect(b2.expected).toMatchObject({ runId: RUN2 });
    const d = await open({}, undefined, 100, true);
    await p.clock.runFor(100);
    expect((await pressNext(d, 1)).expected).not.toHaveProperty("runId"); // not installed: the documented legacy behaviour
    await expect(d.locator("[data-run-unknown]")).toHaveCount(0);
  });
  const guarded = (p: Page) => p.locator("[data-run-guard]");
  const dispatchBypass = async (p: Page) => { // the same render cannot bypass the guard: strip the disabled attribute and click for real
    await p.evaluate(() => { for (const b of Array.from(document.querySelectorAll("main button"))) if (/^Next cue|^Previous$|^Hold$|^Resume$/.test(b.getAttribute("aria-label") ?? (b.textContent ?? "").trim())) b.removeAttribute("disabled"); });
    await next(p).click({ force: true });
    await btn(p, "Hold").click({ force: true });
  };
  for (const mode of ["500", "malformed", "bad-json", "hang"]) it(`first run read "${mode}": run-dependent commands are paused (buttons AND dispatch), zero mutations; Try again recovers to the exact run id`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ runId: RUN, runsMode: mode }, undefined, 100, true);
    await p.clock.runFor(12_000);
    await expect(guarded(p)).toContainText("paused");
    for (const n of ["Previous", "Hold", "Jump"]) await expect(btn(p, n)).toBeDisabled();
    await expect(next(p)).toBeDisabled();
    await dispatchBypass(p);
    await p.waitForTimeout(150);
    expect(await patches(p)).toHaveLength(0);
    await p.evaluate(() => { (window as any).__runsMode = null; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await guarded(p).getByRole("button", { name: "Try again" }).click();
    await expect(guarded(p)).toHaveCount(0);
    expect((await pressNext(p, 1)).expected).toMatchObject({ runId: RUN });
  });
  it("R2-F1: an enabled answer WITHOUT a run field is malformed: paused (buttons and dispatch), zero mutations; recovery sends the exact id; explicit run:null and enabled:false stay legacy", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ runId: RUN, runsMode: "no-run-field" }, undefined, 100, true);
    await p.clock.runFor(100);
    await expect(guarded(p)).toContainText("paused");
    await expect(next(p)).toBeDisabled();
    await dispatchBypass(p);
    await p.waitForTimeout(150);
    expect(await patches(p)).toHaveLength(0);
    await p.evaluate(() => { (window as any).__runsMode = null; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await guarded(p).getByRole("button", { name: "Try again" }).click();
    await expect(guarded(p)).toHaveCount(0);
    expect((await pressNext(p, 1)).expected).toMatchObject({ runId: RUN });
    const n = await open({ runsMode: "null-run" }, undefined, 100, true); // verified no run: documented legacy behaviour
    await n.clock.runFor(100);
    await expect(guarded(n)).toHaveCount(0);
    expect((await pressNext(n, 1)).expected).not.toHaveProperty("runId");
    const d = await open({}, undefined, 100, true); // explicit enabled:false
    await d.clock.runFor(100);
    await expect(guarded(d)).toHaveCount(0);
    expect((await pressNext(d, 1)).expected).not.toHaveProperty("runId");
  });
  it("a known run then a failing refresh: commands still go, and every one carries that same id (never omitted); the server fence stays effective", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ runId: RUN }, undefined, 100, true);
    await p.clock.runFor(100);
    await expect(next(p)).toBeEnabled();
    await p.evaluate(() => { (window as any).__runsMode = "500"; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.clock.runFor(16_000);
    await expect(p.locator("[data-run-unknown]")).toContainText("last confirmed run");
    expect(await guarded(p).count()).toBe(0);
    expect((await pressNext(p, 1)).expected).toMatchObject({ runId: RUN });
  });
  it("explicit disabled/no-run keeps the documented legacy behaviour (no id), also across a later failed refresh", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, 100, true);
    await p.clock.runFor(100);
    await expect(guarded(p)).toHaveCount(0);
    await p.evaluate(() => { (window as any).__runsMode = "500"; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.clock.runFor(16_000);
    await expect(next(p)).toBeEnabled();
    expect((await pressNext(p, 1)).expected).not.toHaveProperty("runId");
  });
  it("an account change, an event change and a stale answer cannot restore old trust", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ userId: "alice", runId: RUN }, undefined, 100, true);
    await p.clock.runFor(100);
    await expect(next(p)).toBeEnabled();
    await p.evaluate(() => { (window as any).__runsMode = "queue"; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.evaluate(() => (window as any).__setUser("bob")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await expect(guarded(p)).toBeVisible(); // Bob starts with NO trust
    await expect(next(p)).toBeDisabled();
    await p.clock.runFor(16_000); // more reads queue up; Bob's first read is held
    const ok = (id: string) => `new Response(JSON.stringify({ok:true,enabled:true,run:{id:'${id}',basis:{kind:'draft'},startedAt:null}}),{status:200})`;
    const reads = await w<number>(p, "__runsQ.length");
    await p.evaluate(`window.__runsQ[0](${ok(RUN)})`); // a stale answer (queued while Alice was on screen)
    await p.waitForTimeout(100);
    await expect(next(p)).toBeDisabled();
    await p.evaluate(`window.__runsQ[${reads - 1}](${ok(RUN2)})`); // Bob's own newest read
    await expect(next(p)).toBeEnabled();
    expect((await pressNext(p, 1)).expected).toMatchObject({ runId: RUN2 });
    await p.evaluate(() => (window as any).__setEvent("event-2")); // eslint-disable-line @typescript-eslint/no-explicit-any
    await expect(guarded(p)).toBeVisible(); // a new event starts untrusted too (its read is not understood here)
    await expect(next(p)).toBeDisabled();
  });
  it("a late older read cannot overwrite a newer one", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, 100, true);
    await p.evaluate(() => { (window as any).__runsMode = "queue"; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await p.clock.runFor(16_000);
    await p.clock.runFor(16_000);
    const reads = await w<number>(p, "__runsQ.length");
    expect(reads).toBeGreaterThanOrEqual(2);
    const ok = (id: string) => `new Response(JSON.stringify({ok:true,enabled:true,run:{id:'${id}',basis:{kind:'draft'},startedAt:null}}),{status:200})`;
    await p.evaluate(`window.__runsQ[${reads - 1}](${ok(RUN2)})`); // the newest read answers first
    await p.evaluate(`window.__runsQ[0](${ok(RUN)})`); // an old read answers late
    await p.waitForTimeout(100);
    expect((await pressNext(p, 1)).expected).toMatchObject({ runId: RUN2 });
  });
});

/** Every control and text must lie inside the viewport (the page itself never scrolls sideways); the primary controls must be reachable by scrolling and not covered. */
async function geometry(p: Page, panelOpen: boolean) {
  return p.evaluate((open) => {
    const vw = document.documentElement.clientWidth; const bad: string[] = [];
    const sel = "main :is(h1,h2,p,span,label,button,a,input,textarea,strong,li)";
    for (const el of Array.from(document.querySelectorAll(sel))) {
      if (el.closest(".sr-only")) continue;
      if (el.closest("[data-session-chips]")) { const r = el.getBoundingClientRect(); if (r.width === 0) continue; continue; } // internal horizontal scroll is allowed
      const r = el.getBoundingClientRect(); if (!r.width && !r.height) continue;
      const n = `${el.tagName}:${el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 24)}`;
      if (r.left < -0.5 || r.right > vw + 0.5) bad.push(`outside viewport ${n} [${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
      const cs = getComputedStyle(el);
      if (cs.overflowX !== "visible" && cs.overflowX !== "auto" && el.scrollWidth > el.clientWidth + 1) bad.push(`clipped ${n}`);
      if (parseFloat(cs.fontSize) < 11) bad.push(`small ${n}`);
    }
    if (document.documentElement.scrollWidth > vw + 1) bad.push(`page scrolls sideways ${document.documentElement.scrollWidth}>${vw}`);
    const names = ["Log out", "Back to Console", "Hold", "Previous", "Jump", "Alert", "Notes", "Broadcast"];
    const targets = Array.from(document.querySelectorAll("main button, main a")).filter((e) => /^Next cue/.test(e.getAttribute("aria-label") ?? "") || names.includes(e.getAttribute("aria-label") ?? (e.textContent ?? "").trim()));
    for (const t of targets) {
      t.scrollIntoView({ block: "center" });
      const r = t.getBoundingClientRect(); const label = t.getAttribute("aria-label") ?? t.textContent;
      if (r.bottom > innerHeight + 0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.left < -0.5) { bad.push(`unreachable ${label}`); continue; }
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && (top === t || t.contains(top) || top.contains(t) || top.closest('[aria-live]'))) continue;
      if (!top || true) bad.push(`covered ${label} by ${top?.tagName}`);
    }
    return { bad, open };
  }, panelOpen);
}
describe("R08: containment and reachability", () => {
  const states: [string, Record<string, unknown>][] = [
    ["mine", {}],
    ["other holds it", { row: held(2, { controller_id: OTHER, controller_claimed_at: iso() }), authority: authorityFor(OTHER, iso(), { holder: { name: "Alex", bound: true } }) }],
    ["no control", { row: held(2, { controller_id: null, controller_claimed_at: null }), authority: authorityFor(null, null) }],
    ["viewer", { role: "viewer", caps: ["live.observe"] }],
  ];
  for (const [w0, h0] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) for (const big of [false, true]) {
    it(`${w0}x${h0}${big ? " at 200% text" : ""}: long names, every state, quick panels open`, async (ctx) => {
      if (SKIP(ctx)) return;
      const all: string[] = [];
      for (const [name, extra] of states) {
        const p = await open({ long: true, ...extra }, { width: w0, height: h0 }, big ? 200 : 100);
        await next(p).waitFor();
        all.push(...(await geometry(p, false)).bad.map((x) => `${name}: ${x}`));
        if (name === "mine") {
          for (const panel of ["Notes", "Alert", "Broadcast", "Jump"]) {
            await btn(p, panel).click();
            all.push(...(await geometry(p, true)).bad.map((x) => `${name}/${panel}: ${x}`));
            await p.keyboard.press("Escape");
          }
          await next(p).click(); await p.evaluate("window.__h.reject(0)");
          await expect(p.locator("[data-unresolved-command]").first()).toBeVisible();
          all.push(...(await geometry(p, false)).bad.map((x) => `unresolved: ${x}`));
          await shot(p, `remote-${w0}x${h0}${big ? "-200" : ""}`);
        }
        if (all.length && (globalThis as any).__dumpPage) await (globalThis as any).__dumpPage(p, `remote-r08-${Date.now()}`);
        await p.close();
      }
      expect(all).toEqual([]);
    });
  }
});
