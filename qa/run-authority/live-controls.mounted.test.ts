// @vitest-environment node
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { prepare, type Prepared } from "./build";

// Batch 2 live controls on the ACTUAL Run panel, real store and command client, real keystrokes: keyboard arming, Skip and Cut with
// a reason, no dialog on routine Go, the run id sent with commands, capability-shaped controls, the degraded banner and refusal,
// execution-evidence notes, start blockers, hold explanation. Fetch and the Supabase client are the scripted fixture (fixture.ts):
// no server, database, display or broadcast. Skipped, loudly, where Chromium cannot launch:  npx vitest run qa/run-authority
const SHOTS = process.env.RUN_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
let preparedLog: Prepared;
let dirLog = "";
beforeAll(async () => {
  prepared = await prepare("entry.tsx");
  ({ browser, skipReason, dir } = prepared);
  preparedLog = await prepare("entry-log.tsx");
  dirLog = preparedLog.dir;
}, 120_000);
afterAll(async () => {
  await prepared?.close();
  await preparedLog?.close();
});
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001", OTHER = "op-other11";
const RUN = "44444444-4444-4444-8444-444444444444";
const fresh = () => new Date().toISOString();
type Cfg = Record<string, unknown>;
const rowWith = (patch: Record<string, unknown>, version = 20) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version, controller_id: ME, controller_claimed_at: fresh(), ...patch });
async function open(cfg: Cfg = {}, size = { width: 1024, height: 900 }): Promise<Page> {
  const useLog = "runLog" in cfg;
  const page = await (useLog ? preparedLog.browser! : browser!).newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[live-controls pageerror]", String(e).slice(0, 300)));
  const full = { row: rowWith({}), authority: { ok: true, serverNow: fresh(), controllerId: ME, claimedAt: fresh(), version: 20, holder: null, request: null, capabilities: { receipts: false } }, ...cfg };
  await page.goto(`file://${path.join(useLog ? dirLog : dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  if (useLog) await page.locator("[data-execution-log]").waitFor();
  else await page.getByRole("button", { name: /Next cue|Start/ }).first().waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
const patches = async (page: Page) => (await h<Call[]>(page, "(x)=>x.calls()")).filter((c) => c.method === "PATCH");
const reply = (page: Page, i: number, status: number, body: unknown) => page.evaluate(`window.__h.json(${i}, ${status}, ${JSON.stringify(body)})`);
const accepted = (page: Page, i: number, patch: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => reply(page, i, 200, { ok: true, state: rowWith({ version: 21 + i, ...patch }), ...extra });
const shot = async (page: Page, name: string) => {
  if (SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
};
const settle = async (page: Page, field: ReturnType<Page["getByLabel"]>) => {
  await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
  await field.click();
};

describe("Run live controls (Batch 2), mounted", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[live-controls mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  it("KEYBOARD ARMING: keys do nothing until armed; armed they Go / Back / Hold; Escape, losing control and leaving the window all disarm", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const toggle = page.getByRole("button", { name: /Keys (off|ARMED)/ });
    await expect(toggle).toHaveText("Keys off");
    await page.keyboard.press("ArrowRight");
    expect(await patches(page)).toHaveLength(0); // unarmed: nothing sent
    await toggle.click();
    await expect(toggle).toHaveText("Keys ARMED");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await shot(page, "b2-keys-armed-1024x900");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "next", clientId: ME });
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 3, startedAt: fresh() } } });
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveText("Keys off");
    await page.keyboard.press("ArrowLeft");
    expect(await patches(page)).toHaveLength(1);
    // arm with the A key, then leave the window: disarmed
    await page.keyboard.press("a");
    await expect(toggle).toHaveText("Keys ARMED");
    await page.evaluate("window.dispatchEvent(new Event('blur'))");
    await expect(toggle).toHaveText("Keys off");
    // arm again, then another operator takes control: disarmed, and a key press sends nothing
    await toggle.click();
    await expect(toggle).toHaveText("Keys ARMED");
    await page.evaluate(`window.__h.push({ controller_id: "${OTHER}", controller_claimed_at: new Date().toISOString() })`);
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveText("Keys off");
    await page.keyboard.press("ArrowRight");
    expect(await patches(page)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("a routine Go (button or armed key) never opens a dialog; Start, End, Skip and Cut do", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 3, startedAt: fresh() } } });
    await page.getByRole("button", { name: "Skip next…" }).click();
    await expect(page.getByRole("dialog", { name: "Skip next cue?" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Cut next…" }).click();
    await expect(page.getByRole("dialog", { name: "Cut next cue?" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "End show…" }).click();
    await expect(page.getByRole("alertdialog", { name: "Finish the session?" })).toBeVisible();
    expect(await patches(page)).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("SKIP asks why first (3+ characters), says what it does, then sends skipCue with the reason, the command id and what the operator saw; Cut sends cutCue", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Skip next…" }).click();
    const dlg = page.getByRole("dialog", { name: "Skip next cue?" });
    await expect(dlg).toContainText("not performed in this run");
    await expect(dlg).toContainText("plan is not changed");
    await expect(dlg.getByRole("button", { name: "Skip cue" })).toBeDisabled();
    await settle(page, dlg.getByLabel(/Why/));
    await page.keyboard.type("Speaker is late");
    await shot(page, "b2-skip-dialog-1024x900");
    await dlg.getByRole("button", { name: "Skip cue" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    const sent = (await patches(page))[0].body!;
    expect(sent).toMatchObject({ action: "skipCue", reason: "Speaker is late", clientId: ME, expected: { sessionId: "session-a", order: 2 } });
    expect(String(sent.commandId)).toMatch(/^[0-9a-f-]{36}$/);
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 4, startedAt: fresh() } } });
    await expect(dlg).toHaveCount(0);
    await page.getByRole("button", { name: "Cut next…" }).isDisabled(); // order 4 is the last cue: nothing left to cut
    await page.close();
    const p2 = await open();
    await p2.getByRole("button", { name: "Cut next…" }).click();
    const d2 = p2.getByRole("dialog", { name: "Cut next cue?" });
    await expect(d2).toContainText("cancels it in the plan");
    await settle(p2, d2.getByLabel(/Why/));
    await p2.keyboard.type("Removed to recover time");
    await d2.getByRole("button", { name: "Cut cue" }).click();
    await expect.poll(async () => (await patches(p2)).length).toBe(1);
    expect((await patches(p2))[0].body).toMatchObject({ action: "cutCue", reason: "Removed to recover time" });
    await p2.close();
  }, 60_000);

  it("a refused Skip (stale screen) keeps nothing hidden: the show did not move and the message says the show moved on", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Skip next…" }).click();
    const dlg = page.getByRole("dialog", { name: "Skip next cue?" });
    await settle(page, dlg.getByLabel(/Why/));
    await page.keyboard.type("Running late");
    await dlg.getByRole("button", { name: "Skip cue" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await reply(page, 0, 409, { ok: false, code: "state_changed", error: "The show moved on since you pressed this.", state: rowWith({ version: 25, progress_by_session: { "session-a": { currentOrder: 3, startedAt: fresh() } } }) });
    await expect(page.getByText("The show moved on since you pressed that.")).toBeVisible();
    await page.close();
  }, 40_000);

  it("the RUN this screen drives is sent with each command; a refusal because it cannot be confirmed is said in words", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ runId: RUN });
    await expect(page.getByText(/Planned times follow issued version 2/)).toBeVisible();
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    expect((await patches(page))[0].body).toMatchObject({ action: "next", expected: { order: 2, runId: RUN } });
    await reply(page, 0, 409, { ok: false, code: "context_unverifiable", error: "Couldn't confirm which run this screen is driving, so nothing was done." });
    await expect(page.getByText(/Couldn't confirm which run this screen is driving/)).toBeVisible();
    await page.close();
    // no run known (recording not installed): no run id is claimed
    const p2 = await open({ runId: null });
    await p2.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(p2)).length).toBe(1);
    expect((await patches(p2))[0].body!.expected as Record<string, unknown>).not.toHaveProperty("runId");
    await p2.close();
  }, 40_000);

  it("CAPABILITIES shape the screen: a caller can Go/Hold but sees no Skip, Cut or End; someone with no call capability is read-only", async (ctx) => {
    if (SKIP(ctx)) return;
    const caller = await open({ role: "viewer", caps: ["live.observe", "live.call"] });
    await expect(caller.getByRole("button", { name: /Next cue/ })).toBeEnabled();
    await expect(caller.getByRole("button", { name: "Hold" })).toBeEnabled();
    await expect(caller.getByRole("button", { name: "Skip next…" })).toHaveCount(0);
    await expect(caller.getByRole("button", { name: "Cut next…" })).toHaveCount(0);
    await expect(caller.getByRole("button", { name: "End show…" })).toHaveCount(0);
    await caller.close();
    const controller = await open({ role: "viewer", caps: ["live.observe", "live.call", "live.control"] });
    await expect(controller.getByRole("button", { name: "Skip next…" })).toBeVisible();
    await controller.close();
    const watcher = await open({ role: "viewer", caps: ["live.observe"] });
    await expect(watcher.getByRole("button", { name: /Next cue/ })).toBeDisabled();
    await expect(watcher.locator("[data-authority]")).toHaveAttribute("data-authority", "read-only");
    await expect(watcher.locator("[data-authority]")).toContainText("watch the show but not run it");
    await watcher.close();
  }, 60_000);

  it("DEGRADED: when the connection drops the banner says live commands are stopped and why; a Go is refused here, sent nowhere and saved nowhere; on reconnect the screen re-reads before commands return", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.evaluate("window.__h.channel('CLOSED')");
    const banner = page.locator("[data-degraded]");
    await expect(banner).toHaveAttribute("data-degraded", "offline");
    await expect(banner).toContainText("live commands are stopped");
    await expect(banner).toContainText("lost its connection");
    await expect(banner).toContainText("emergency pack");
    await banner.getByText(/What still works/).click();
    await expect(banner).toContainText("No live command waits for later");
    await shot(page, "b2-degraded-1024x900");
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect(page.getByText(/Nothing was sent, and nothing is saved to send later/)).toBeVisible();
    expect(await patches(page)).toHaveLength(0);
    await page.evaluate("window.__h.channel('SUBSCRIBED')");
    await expect(banner).toHaveCount(0);
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1); // a deliberate press goes through again; nothing was replayed
    expect((await patches(page))).toHaveLength(1);
    await page.close();
  }, 40_000);

  it("EXECUTION EVIDENCE is separate from acceptance: accepted-but-not-recorded, no-log-installed and still-writing each say so", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const next = page.getByRole("button", { name: /Next cue/ });
    await next.click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 3, startedAt: fresh() } } }, { execution: { enabled: true, recorded: false } });
    await expect(page.locator("[data-execution-evidence='not-saved']")).toContainText("the show moved. But the record of that action was NOT saved");
    await shot(page, "b2-evidence-not-saved-1024x900");
    await next.click();
    await expect.poll(async () => (await patches(page)).length).toBe(2);
    await accepted(page, 1, { progress_by_session: { "session-a": { currentOrder: 4, startedAt: fresh() } } }, { execution: { enabled: false, recorded: false } });
    await expect(page.locator("[data-execution-evidence='not-installed']")).toContainText("keeps no execution log");
    await page.close();
    const p2 = await open();
    await p2.getByRole("button", { name: /Next cue/ }).click();
    await expect.poll(async () => (await patches(p2)).length).toBe(1);
    await accepted(p2, 0, {}, { execution: { enabled: true, recorded: null, pending: true } });
    await expect(p2.locator("[data-execution-evidence='pending']")).toContainText("still being written");
    await p2.close();
  }, 60_000);

  const needsSnap = (reqs: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ ok: true, enabled: true, serverNow: fresh(), planVersion: 3, basis: { status: "none" }, userId: "u", myPersonIds: [], requirements: reqs, assignments: [], assertions: [], people: [], media: [], essentials: [], perms: {}, can: {}, ...extra });
  const need = (id: string, cue: string, title: string, o: Record<string, unknown> = {}) => ({ id, eventId: "event-1", kind: "resource", scope: { level: "cue", id: cue }, title, quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: null, ownerName: "Sam", ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "2026-10-26T00:00:00Z", updatedAt: "2026-10-26T00:00:00Z", removedAt: null, ...o });

  it("SHOW NEEDS on the Run screen (Batch 3): blockers for what is on and next, with cause and owner; needs on a cue already passed stay out; nothing recorded or unreadable is said as such and is never 'ready'", async (ctx) => {
    if (SKIP(ctx)) return;
    // current cue is 2 (p2); p3 is next; p1 is already past, so it is not part of "now and next"
    const blocking = await open({ readiness: needsSnap([need("n1", "p3", "Wireless mic"), need("n2", "p1", "Past cue need")]) });
    const strip = blocking.locator("[data-show-needs]");
    await expect(strip).toHaveAttribute("data-show-needs", "blocking");
    await expect(strip).toContainText("1 critical need for now and next");
    await expect(strip).toContainText("Wireless mic");
    await expect(strip).toContainText("Nobody assigned");
    await expect(strip).toContainText("owner Sam");
    await expect(strip).not.toContainText("Past cue need");
    await shot(blocking, "b3-run-show-needs-1024x900");
    await blocking.close();
    const none = await open({ readiness: needsSnap([]) });
    await expect(none.locator("[data-show-needs]")).toHaveAttribute("data-show-needs", "none");
    await expect(none.locator("[data-show-needs]")).toContainText("readiness hasn't been assessed");
    await none.close();
    const unreadable = await open({});
    await expect(unreadable.locator("[data-show-needs]")).toHaveAttribute("data-show-needs", "unavailable");
    await unreadable.close();
  }, 60_000);

  it("START CHECK includes the show's needs: unconfirmed critical needs are listed and do NOT block the start (the owner decides that), and 'no data' is 'unknown', not 'ok'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ progress_by_session: {} }), readiness: needsSnap([need("n1", "p1", "Wireless mic"), need("n2", "p2", "Stage lighting")]) });
    await page.getByRole("button", { name: "Start" }).first().click();
    const dlg = page.getByRole("alertdialog", { name: "Start the session?" });
    await expect(dlg).toContainText("2 critical needs not confirmed");
    await expect(dlg).toContainText("Starting is still allowed");
    await expect(dlg.locator("[data-start-blockers]")).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
    await page.close();
    const nodata = await open({ row: rowWith({ progress_by_session: {} }) });
    await nodata.getByRole("button", { name: "Start" }).first().click();
    await expect(nodata.getByRole("alertdialog", { name: "Start the session?" })).toContainText("Nothing is known about whether the show's needs are met");
    await nodata.close();
  }, 60_000);

  it("START is blocked, with the reason in words, until this device holds control; a draft plan or offline display never blocks it", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ progress_by_session: {}, controller_id: null, controller_claimed_at: null }), authority: { ok: true, serverNow: fresh(), controllerId: null, claimedAt: null, version: 20, holder: null, request: null, capabilities: { receipts: false } } });
    await page.getByRole("button", { name: "Start" }).first().click();
    const dlg = page.getByRole("alertdialog", { name: "Start the session?" });
    await expect(dlg.locator("[data-start-blockers]")).toContainText("Nobody holds control");
    await expect(dlg.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
    await shot(page, "b2-start-blocked-1024x900");
    await page.keyboard.press("Escape");
    await page.close();
    const ok = await open({ row: rowWith({ progress_by_session: {} }) });
    await ok.getByRole("button", { name: "Start" }).first().click();
    const d2 = ok.getByRole("alertdialog", { name: "Start the session?" });
    await expect(d2.locator("[data-start-blockers]")).toHaveCount(0);
    await expect(d2.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
    await expect(d2).toContainText("Run recording is not installed on this database");
    await ok.close();
  }, 60_000);

  it("HOLD is explained: while on Hold the screen says the countdown is frozen, the clock keeps running and nothing advances by itself", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ row: rowWith({ paused_at: fresh() }) });
    await expect(page.locator("[data-hold-rules]")).toContainText("Hold freezes this cue's countdown");
    await expect(page.locator("[data-hold-rules]")).toContainText("Nothing advances on its own");
    await page.close();
  }, 30_000);

  it("fits a phone (390x844) and a short landscape screen (1024x600) with the new controls and no sideways scroll", async (ctx) => {
    if (SKIP(ctx)) return;
    for (const size of [{ width: 390, height: 844 }, { width: 1024, height: 600 }]) {
      const page = await open({}, size);
      expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
      for (const name of [/Next cue/, /Hold/, /Skip next/, /Keys/]) {
        const b = page.getByRole("button", { name }).first();
        await expect(b).toBeVisible();
        const box = (await b.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      }
      if (size.width === 390) await shot(page, "b2-run-controls-390x844");
      await page.close();
    }
  }, 40_000);

  it("RUN RECORD panel: lists what was recorded, keeps the last list when a refresh fails, says plainly when no log is installed, records standby/response (not 'observed'), and corrects a time with a reason", async (ctx) => {
    if (SKIP(ctx)) return;
    const events = [
      { id: "e1", seq: 1, kind: "arrival", occurredAt: "2026-10-26T14:00:00.000Z", cueName: "Cue 1", programId: "p1", occurrenceId: "o1", actorName: "Pat", detail: { repeat: false } },
      { id: "e2", seq: 2, kind: "skip", occurredAt: "2026-10-26T14:05:00.000Z", cueName: "Cue 2", programId: "p2", reason: "Speaker late", actorName: "Pat" },
    ];
    const page = await open({ runLog: events, tz: "America/New_York", fmt: "24h" }, { width: 1024, height: 1400 });
    const panel = page.locator("[data-execution-log]");
    await expect(panel.getByRole("list", { name: "Recorded events" })).toContainText("Not performed (skipped) “Cue 2”: Speaker late");
    await expect(panel).toContainText("10:05"); // 14:05Z in New York, 24-hour
    await panel.getByLabel("Department").fill("Audio");
    await panel.getByRole("button", { name: "Department responded" }).click();
    await expect.poll(async () => (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).filter((c) => c.method === "POST").length).toBe(1);
    const fact = (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).find((c) => c.method === "POST")!;
    expect(fact.url).toContain("/run-log/facts");
    expect(fact.body).toMatchObject({ kind: "response", programId: "p3", department: "Audio" });
    expect(String(fact.body!.factId)).toMatch(/^[0-9a-f-]{36}$/);
    await expect(panel.locator("[data-log-notice]")).toHaveText("Recorded.");
    // the correction form: a reason is required and the text says nothing is re-run
    await panel.getByRole("button", { name: "Correct time" }).first().click();
    const form = panel.getByRole("group", { name: "Correct a recorded time" });
    await expect(form).toContainText("The original record stays");
    await expect(form.getByRole("button", { name: "Record correction" })).toBeDisabled();
    await form.getByLabel("Correct time").fill("2026-10-26T09:58");
    await form.getByLabel("Why").fill("Wrong time captured");
    await form.getByRole("button", { name: "Record correction" }).click();
    await expect.poll(async () => (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).filter((c) => c.method === "POST").length).toBe(2);
    const corr = (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).filter((c) => c.method === "POST")[1];
    expect(corr.url).toContain("/run-log/corrections");
    expect(corr.body).toMatchObject({ correctsEventId: "e1", type: "log-correction", field: "actualStart", reason: "Wrong time captured" });
    await shot(page, "b2-run-record-1024");
    // a failing refresh keeps what was shown and says so
    await page.evaluate("window.__h.failLog(true)");
    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect(panel).toContainText("Couldn't refresh the record. Showing what was last read.");
    await expect(panel.getByRole("list", { name: "Recorded events" })).toContainText("Cue 2");
    await page.close();
    const none = await open({ runLog: "disabled" }, { width: 1024, height: 1400 });
    await expect(none.locator("[data-execution-log]")).toContainText("isn't installed on this database");
    await expect(none.locator("[data-execution-log]").getByRole("list", { name: "Recorded events" })).toHaveCount(0);
    await none.close();
  }, 60_000);

  it("RECOVERY after a missed change (real store): a failed or older read keeps commands stopped and says why; Retry with a good read ends it; nothing was sent or replayed meanwhile", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const banner = page.locator("[data-degraded]");
    const next = page.getByRole("button", { name: /Next cue/ });
    // the screen misses two changes, and the re-read FAILS
    await page.evaluate("window.__h.scriptReads(['fail']); window.__h.pushGap({ progress_by_session: { 'session-a': { currentOrder: 3, startedAt: new Date().toISOString() } } }, 2)");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await expect(banner).toContainText("catching up with changes it missed");
    await expect(banner).toContainText("Couldn't refresh the live state");
    await expect(page.getByRole("button", { name: "Cue 2" })).toHaveCount(0);
    await next.click();
    await expect(page.getByText(/Nothing was sent, and nothing is saved to send later/)).toBeVisible();
    expect(await patches(page)).toHaveLength(0);
    // an OLDER read does not end it either
    await page.evaluate("window.__h.scriptReads(['stale'])");
    await banner.getByRole("button", { name: "Read the live state again" }).click();
    await expect(banner).toContainText("still catching up");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await shot(page, "b2r1-catching-up-1024x900");
    // a good read ends it, and a deliberate press goes through again
    await banner.getByRole("button", { name: "Read the live state again" }).click();
    await expect(banner).toHaveCount(0);
    await next.click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.close();
  }, 40_000);

  it("a hung re-read keeps commands stopped for as long as it hangs", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.evaluate("window.__h.scriptReads(['hang']); window.__h.pushGap({}, 1)");
    await expect(page.locator("[data-degraded]")).toHaveAttribute("data-degraded", "catching-up");
    await page.getByRole("button", { name: /Next cue/ }).click();
    await expect(page.getByText(/Nothing was sent/)).toBeVisible();
    expect(await patches(page)).toHaveLength(0);
    await page.close();
  }, 30_000);

  it("R2: Retry REPLACES a hung read without the hung request ever being answered: the screen recovers, commands stay stopped until then, nothing was sent or replayed", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const banner = page.locator("[data-degraded]");
    const next = page.getByRole("button", { name: /Next cue/ });
    await page.evaluate("window.__h.scriptReads(['hang']); window.__h.pushGap({ progress_by_session: { 'session-a': { currentOrder: 3, startedAt: new Date().toISOString() } } }, 2)");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await next.click();
    expect(await patches(page)).toHaveLength(0);
    // the transport is back, but the first read is still swallowed: wait out the short grace period, then press Retry
    await page.waitForTimeout(1700);
    const readsBefore = (await page.evaluate("window.__h.reads()")) as number;
    await banner.getByRole("button", { name: "Read the live state again" }).click();
    await expect(banner).toHaveCount(0);
    expect((await page.evaluate("window.__h.reads()")) as number).toBe(readsBefore + 1); // one replacement read, no storm
    expect(await patches(page)).toHaveLength(0); // the refused press was not queued
    await next.click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await page.close();
  }, 40_000);

  it("R2: with nobody pressing anything, a read that never answers is given up on, the screen says so, commands stay stopped, and the automatic retry recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    const banner = page.locator("[data-degraded]");
    await page.evaluate("window.__h.scriptReads(['hang']); window.__h.pushGap({}, 1)");
    await expect(banner).toHaveAttribute("data-degraded", "catching-up");
    await expect(banner).toContainText("didn't answer in time", { timeout: 12_000 });
    await shot(page, "b2r2-read-timed-out-1024x900");
    await page.getByRole("button", { name: /Next cue/ }).click();
    expect(await patches(page)).toHaveLength(0);
    await expect(banner).toHaveCount(0, { timeout: 8_000 }); // the backoff retry reads fresh and releases the hold
    await page.close();
  }, 40_000);

  it("PARTIAL CUT: the show moved but the plan still lists the cue: the operator is told exactly that, the Cut is NOT sent again, Check is read-only, and cancelling in the plan is a separate deliberate version-checked step", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Cut next…" }).click();
    const dlg = page.getByRole("dialog", { name: "Cut next cue?" });
    await settle(page, dlg.getByLabel(/Why/));
    await page.keyboard.type("Overran the budget");
    await dlg.getByRole("button", { name: "Cut cue" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 4, startedAt: fresh() } } }, { cut: { recorded: false, programId: "p3", cueName: "Cue 3", why: "changed" }, execution: { enabled: true, recorded: true } });
    const notice = page.locator("[data-partial-cut]");
    await expect(notice).toContainText("The show moved past the cue, but it is still in the plan");
    await expect(notice).toContainText("“Cue 3” was passed over live");
    await expect(notice).toContainText("someone changed that cue at the same moment");
    await expect(notice).toContainText("not sent again");
    await expect(page.getByText("The show moved past the cue, but it is still in the plan. See the notice above.")).toBeVisible();
    await shot(page, "b2r1-partial-cut-1024x900");
    // read-only check: says what the plan shows, sends nothing live
    await notice.getByRole("button", { name: "Check the plan" }).click();
    await expect(notice).toContainText("The plan still shows this cue as active (status confirmed).");
    expect(await patches(page)).toHaveLength(1); // still just the one live command
    // deliberate plan-only recovery: the dialog carries the reason and the CURRENT version, and goes to the cancel route, not the live route
    await notice.getByRole("button", { name: "Cancel it in the plan…" }).click();
    const cancel = page.getByRole("dialog", { name: "Cancel cue" });
    await expect(cancel.getByLabel(/Reason/)).toHaveValue("Overran the budget");
    await cancel.getByRole("button", { name: "Cancel cue" }).click();
    await expect.poll(async () => (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).filter((c) => c.url.endsWith("/cancel")).length).toBe(1);
    const post = (await h<{ url: string; method: string; body: Record<string, unknown> | null }[]>(page, "(x)=>x.others()")).find((c) => c.url.endsWith("/cancel"))!;
    expect(post.url).toBe("/api/programs/p3/cancel");
    expect(post.body).toMatchObject({ eventId: "event-1", reason: "Overran the budget", version: 7 });
    await expect(notice).toHaveCount(0);
    expect(await patches(page)).toHaveLength(1); // the live show was never touched again
    await page.close();
  }, 60_000);

  it("a Cut whose plan change DID stick says nothing alarming, and no notice appears", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "Cut next…" }).click();
    const dlg = page.getByRole("dialog", { name: "Cut next cue?" });
    await settle(page, dlg.getByLabel(/Why/));
    await page.keyboard.type("Overran the budget");
    await dlg.getByRole("button", { name: "Cut cue" }).click();
    await expect.poll(async () => (await patches(page)).length).toBe(1);
    await accepted(page, 0, { progress_by_session: { "session-a": { currentOrder: 4, startedAt: fresh() } } }, { cut: { recorded: true, programId: "p3", cueName: "Cue 3", reasonStored: true } });
    await expect(page.locator("[data-partial-cut]")).toHaveCount(0);
    await expect.poll(async () => (await h<string[]>(page, "(x)=>x.broadcasts()")).some((b) => /cut the next cue/.test(b))).toBe(true);
    await page.close();
  }, 40_000);
});
