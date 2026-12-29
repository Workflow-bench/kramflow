import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { accountId, liveStateOf, runEventsOf, runsOf } from "../scripts/ci/admin.mjs";
import { createFixtureLedger } from "../scripts/ci/fixture-ledger.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// KF-11 and KF-12 against the real app and the real database (the throwaway local stack). A run's history is what is stored in `runs` and `run_events`; the live position and the cue times are what is stored in `live_state`.
//  - Finish, and the commands after a recovery from Finish (Previous or Jump off the finished position), must carry a run id; the run Finish ended is left exactly as it was and the recovery opens a new run; the run fence applies to the new run.
//  - A new run (Start after Reset session progress, or after Finish) must not inherit an earlier run's cue times, and the times it replaces are kept in the record of the start.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;
const CLIENT = "op-e2erun01";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email!);
  await page.locator("#password").fill(password!);
  await page.getByRole("button", { name: "Log In" }).click();
  await page.waitForURL(/\/dashboard|\/e\//);
}
async function createEvent(page: Page, name: string): Promise<string> {
  await page.goto("/dashboard");
  await page.getByLabel("New event name").fill(name);
  const created = page.waitForResponse((res) => res.url().endsWith("/api/events") && res.request().method() === "POST");
  await page.getByRole("button", { name: "Create Event" }).click();
  const res = await created;
  expect(res.ok(), `POST /api/events -> ${res.status()}`).toBe(true);
  const body = await res.json();
  return (body.event?.id ?? body.id) as string;
}
type Reply = { status: number; body: Record<string, unknown> | null };
const send = (page: Page, method: string, path: string, body?: unknown) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p as string, { method: m as string, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body] as const) as Promise<Reply>;

test.describe("run records after Finish, recovery and Reset (KF-11, KF-12)", () => {
  let ledger: ReturnType<typeof createFixtureLedger>;
  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    const owner = (await accountId(process.env, email!)) ?? "";
    expect(owner, "the test account does not exist on the local stack").toBeTruthy();
    ledger = createFixtureLedger(process.env, owner);
  });
  test.afterEach(async () => {
    await ledger.cleanup();
  });

  /** An event with one session of three cues, this device holding control and the session active. */
  async function setup(page: Page, label: string) {
    await signIn(page);
    const eventId = await createEvent(page, `E2E run records ${label} ${Date.now()}`);
    ledger.recordEvent(eventId);
    const sessionId = `kf11-${label}-${Date.now()}`;
    expect((await send(page, "POST", "/api/sessions", { eventId, id: sessionId, day_label: "Day 1", session_label: "Main" })).status).toBe(200);
    for (const name of ["First", "Second", "Third"]) {
      const r = await send(page, "POST", "/api/programs", { eventId, sessionId, name, presenter: "Presenter", duration: 5 });
      expect(r.status, `create ${name}`).toBeLessThan(300);
    }
    const live = async (body: Record<string, unknown>) => send(page, "PATCH", "/api/live", { eventId, clientId: CLIENT, ...body });
    expect((await live({ action: "claimControl" })).status).toBe(200);
    expect((await live({ action: "selectSession", sessionId })).status).toBe(200);
    // The execution record is written after the answer (bounded, best effort): wait until a command's records are stored before reading them.
    const settled = async (action: string, count = 1) => expect.poll(async () => (await runEventsOf(process.env, eventId)).filter((e) => e.kind === "command" && e.action === action).length, { message: `the ${action} record is stored`, timeout: 20_000 }).toBeGreaterThanOrEqual(count);
    const commandOf = async (action: string) => (await runEventsOf(process.env, eventId)).filter((e) => e.kind === "command" && e.action === action).at(-1)!;
    return { eventId, sessionId, live, settled, commandOf };
  }

  test("Finish is stored in the run it ends, with the departure it causes", async ({ page }) => {
    const { eventId, live, settled, commandOf } = await setup(page, "finish");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    const [run] = await runsOf(process.env, eventId);
    expect(run, "Start recorded a run").toBeTruthy();
    expect((await live({ action: "finish", maxOrder: 3 })).status).toBe(200);
    await settled("finish");
    expect((await runsOf(process.env, eventId)).map((r) => ({ id: r.id, state: r.state }))).toEqual([{ id: run.id, state: "ended" }]);
    expect((await commandOf("finish")).run_id, "the Finish command carries the run it ended").toBe(run.id);
    const rows = await runEventsOf(process.env, eventId);
    const finishSeq = (await commandOf("finish")).seq;
    expect(rows.filter((e) => e.seq >= finishSeq).every((e) => e.run_id === run.id), "every record Finish wrote carries the run").toBe(true);
  });

  test("recovery from Finish opens a new run, leaves the ended run exactly as it was, and the run fence applies to the new run", async ({ page }) => {
    const { eventId, sessionId, live, settled, commandOf } = await setup(page, "recover");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "finish", maxOrder: 3 })).status).toBe(200);
    await settled("finish");
    const [first] = await runsOf(process.env, eventId);
    const firstRecords = JSON.stringify((await runEventsOf(process.env, eventId)).filter((e) => e.run_id === first.id));
    expect(first.state).toBe("ended");

    expect((await live({ action: "previous", minOrder: 1 })).status).toBe(200);
    await settled("previous");
    const runs = await runsOf(process.env, eventId);
    expect(runs, "the recovery opened a second run").toHaveLength(2);
    const second = runs[1];
    expect(second.state).toBe("running");
    expect(runs[0], "the ended run is untouched").toEqual(first);
    expect(JSON.stringify((await runEventsOf(process.env, eventId)).filter((e) => e.run_id === first.id)), "its records are untouched").toBe(firstRecords);
    const recovery = await commandOf("previous");
    expect(recovery.run_id, "the recovery command is in the new run").toBe(second.id);
    expect(recovery.detail).toMatchObject({ recoveredFromFinish: true });

    // what follows stays in the new run
    expect((await live({ action: "togglePause" })).status).toBe(200);
    await settled("togglePause");
    expect((await commandOf("togglePause")).run_id).toBe(second.id);

    // the fence: a screen still driving the ended run is refused with nothing written; the new run's id passes
    const before = (await liveStateOf(process.env, eventId))!.version;
    const stale = await live({ action: "togglePause", expected: { sessionId, runId: first.id } });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: "state_changed" });
    expect((await liveStateOf(process.env, eventId))!.version, "the refused command wrote nothing").toBe(before);
    expect((await live({ action: "togglePause", expected: { sessionId, runId: second.id } })).status).toBe(200);
  });

  test("Reset session progress is stored in the run it aborts, and a new Start does not inherit that run's cue times (which stay in the record of the start)", async ({ page }) => {
    const { eventId, sessionId, live, settled, commandOf } = await setup(page, "reset");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    const [first] = await runsOf(process.env, eventId);
    const before = (await liveStateOf(process.env, eventId))!;
    const oldTimes = before.item_actuals;
    expect(Object.keys(oldTimes), "three cues have times").toHaveLength(3);

    expect((await live({ action: "resetSession", sessionId })).status).toBe(200);
    await settled("resetSession");
    expect((await runsOf(process.env, eventId)).map((r) => ({ id: r.id, state: r.state }))).toEqual([{ id: first.id, state: "aborted" }]);
    expect((await commandOf("resetSession")).run_id, "the reset is stored in the run it aborted").toBe(first.id);
    expect((await liveStateOf(process.env, eventId))!.item_actuals, "the reset itself leaves the times").toEqual(oldTimes);

    expect((await live({ action: "start" })).status).toBe(200);
    await settled("start", 2);
    const runs = await runsOf(process.env, eventId);
    expect(runs.map((r) => r.state)).toEqual(["aborted", "running"]);
    const after = (await liveStateOf(process.env, eventId))!;
    expect(Object.keys(after.item_actuals), "only the cue the new run is on has a time").toHaveLength(1);
    const start = await commandOf("start");
    expect(start.run_id).toBe(runs[1].id);
    expect((start.detail as { clearedActuals?: unknown }).clearedActuals, "the earlier run's times are kept in the record of the start").toEqual(oldTimes);
  });

  test("a cue added after Finish does not become the live cue; a fresh browser session still shows the show as finished; Previous lands on the new last cue", async ({ page, browser }, info) => {
    const { eventId, sessionId, live, settled } = await setup(page, "added");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "finish", maxOrder: 3 })).status).toBe(200);
    await settled("finish");
    const finished = (await liveStateOf(process.env, eventId))!;
    expect(finished.progress_by_session[sessionId].currentOrder, "Finish stores last cue + 1").toBe(4);

    expect((await send(page, "POST", "/api/programs", { eventId, sessionId, name: "Added after Finish", presenter: "Presenter", duration: 5 })).status).toBeLessThan(300);
    const after = (await liveStateOf(process.env, eventId))!;
    expect(after.progress_by_session[sessionId].currentOrder, "the position moved to the new last cue + 1: the show is still finished").toBe(5);
    expect(after.version, "the change is a versioned write every screen sees").toBeGreaterThan(finished.version);

    // a browser session that has never seen this event reads the same stored state: finished, not "live on the new cue"
    const fresh = await browser.newContext({ baseURL: info.project.use.baseURL });
    const p2 = await fresh.newPage();
    await signIn(p2);
    await p2.goto(`/e/${eventId}/operator`);
    await expect(p2.getByText("Session finished.")).toBeVisible({ timeout: 30_000 });
    await expect(p2.getByRole("button", { name: /Next cue/ })).toHaveCount(0);
    await fresh.close();

    // Previous from the finished position lands on the new last cue (position 4), and opens the recovery run
    expect((await live({ action: "previous", minOrder: 1 })).status).toBe(200);
    expect((await liveStateOf(process.env, eventId))!.progress_by_session[sessionId].currentOrder).toBe(4);
    await settled("previous");
    expect((await runsOf(process.env, eventId)).map((r) => r.state)).toEqual(["ended", "running"]);
  });

  test("concurrent recoveries, a repeated command id and a stale screen cannot create a second recovery run or change the ended run", async ({ page }) => {
    const { eventId, sessionId, live, settled } = await setup(page, "race");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "finish", maxOrder: 3 })).status).toBe(200);
    await settled("finish");
    const [first] = await runsOf(process.env, eventId);

    // two recoveries at once (two taps, or a retry racing its original): at most one moves the show off the finished position, and there is never more than one running run
    const [a, b] = await Promise.all([live({ action: "previous", minOrder: 1, commandId: randomUUID() }), live({ action: "previous", minOrder: 1, commandId: randomUUID() })]);
    expect([a.status, b.status].filter((s) => s === 200).length, `statuses ${a.status}, ${b.status}`).toBeGreaterThanOrEqual(1);
    await settled("previous");
    let runs = await runsOf(process.env, eventId);
    expect(runs.filter((r) => r.state === "running"), "exactly one running run").toHaveLength(1);
    expect(runs.filter((r) => r.state === "ended"), "the ended run is still the only ended run").toHaveLength(1);
    expect(runs[0], "the ended run is unchanged").toEqual(first);
    expect(runs.length, "no extra run").toBeLessThanOrEqual(2);
    const second = runs.find((r) => r.state === "running")!;

    // a lost acknowledgement: the SAME command id sent again is answered as a replay and writes nothing
    const id = randomUUID();
    const before = (await liveStateOf(process.env, eventId))!;
    const sent = await live({ action: "togglePause", commandId: id, expected: { sessionId, runId: second.id } });
    expect(sent.status).toBe(200);
    await settled("togglePause");
    const again = await live({ action: "togglePause", commandId: id, expected: { sessionId, runId: second.id } });
    expect(again.status).toBe(200);
    expect(again.body, "the second delivery is a replay").toMatchObject({ replayed: true });
    expect((await liveStateOf(process.env, eventId))!.version, "applied once").toBe(before.version + 1);
    const rows = await runEventsOf(process.env, eventId);
    expect(rows.filter((e) => e.command_id === id), "recorded once").toHaveLength(1);
    runs = await runsOf(process.env, eventId);
    expect(runs.filter((r) => r.state === "running")).toHaveLength(1);

    // a stale screen (wrong position) and a stale run are refused with nothing written
    const v = (await liveStateOf(process.env, eventId))!.version;
    expect((await live({ action: "next", maxOrder: 3, expected: { sessionId, order: 99 } })).status).toBe(409);
    expect((await live({ action: "next", maxOrder: 3, expected: { sessionId, runId: first.id } })).status).toBe(409);
    expect((await liveStateOf(process.env, eventId))!.version).toBe(v);
    expect(await runsOf(process.env, eventId)).toEqual(runs);
  });

  test("the run record, the run report and a fresh browser session agree with the stored history of a recovered run", async ({ page, browser }, info) => {
    const { eventId, sessionId, live, settled } = await setup(page, "report");
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "finish", maxOrder: 3 })).status).toBe(200);
    await settled("finish");
    expect((await live({ action: "previous", minOrder: 1 })).status).toBe(200);
    await settled("previous");
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    await expect.poll(async () => (await runEventsOf(process.env, eventId)).filter((e) => e.kind === "command" && e.action === "next").length, { timeout: 20_000 }).toBe(2);
    const [r1, r2] = await runsOf(process.env, eventId);
    const rows = await runEventsOf(process.env, eventId);

    // the run record API returns exactly what is stored, per run
    for (const run of [r1, r2]) {
      const api = await send(page, "GET", `/api/events/${eventId}/run-log?runId=${run.id}&limit=200`);
      expect(api.status).toBe(200);
      const events = (api.body?.events ?? []) as { id: string; runId: string | null }[];
      expect(events.map((e) => e.id).sort(), `run record of ${run.state} run equals the stored rows`).toEqual(rows.filter((e) => e.run_id === run.id).map((e) => e.id).sort());
      expect(events.every((e) => e.runId === run.id)).toBe(true);
    }
    expect(rows.filter((e) => e.run_id === null && e.kind !== "command"), "no cue record is left outside a run").toHaveLength(0);
    expect(rows.filter((e) => e.action === "finish" && e.kind === "command").every((e) => e.run_id === r1.id)).toBe(true);

    // the run report reads the chain: the cues performed before Finish and after the recovery are both in it, and it says so
    const arrivals = new Set(rows.filter((e) => e.kind === "arrival" && e.occurrence_id).map((e) => e.occurrence_id));
    const rep = await send(page, "GET", `/api/events/${eventId}/reports/issued-vs-run?showId=${encodeURIComponent(sessionId)}`);
    expect(rep.status).toBe(200);
    const report = rep.body?.report as { performedCount: number; limits: string[]; complete: boolean };
    expect(report.performedCount, "the report counts every performance of both runs").toBe(arrivals.size);
    expect(report.limits.join(" ")).toMatch(/continues 1 earlier run/);

    // a fresh browser session: the Run record shows the current run's events (the recovery run), not the ended run's
    const fresh = await browser.newContext({ baseURL: info.project.use.baseURL });
    const p2 = await fresh.newPage();
    await signIn(p2);
    await p2.goto(`/e/${eventId}/operator`);
    const list = p2.getByRole("list", { name: "Recorded events" });
    await expect(list).toBeVisible({ timeout: 30_000 });
    const shown = Math.min(25, rows.filter((e) => e.run_id === r2.id).length);
    await expect(list.locator("li")).toHaveCount(shown);
    await expect(list).not.toContainText("finish");
    await fresh.close();
  });

  test("starting one session never clears another session's cue times", async ({ page }) => {
    const { eventId, sessionId, live, settled } = await setup(page, "twoshows");
    const other = `kf12-b-${Date.now()}`;
    expect((await send(page, "POST", "/api/sessions", { eventId, id: other, day_label: "Day 1", session_label: "Other" })).status).toBe(200);
    for (const name of ["B one", "B two"]) expect((await send(page, "POST", "/api/programs", { eventId, sessionId: other, name, presenter: "P", duration: 5 })).status).toBeLessThan(300);
    // run the other show a little, so it has cue times
    expect((await live({ action: "selectSession", sessionId: other })).status).toBe(200);
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 2 })).status).toBe(200);
    const bTimes = (await liveStateOf(process.env, eventId))!.item_actuals;
    expect(Object.keys(bTimes)).toHaveLength(2);
    // the main show: run, reset, start again
    expect((await live({ action: "selectSession", sessionId })).status).toBe(200);
    expect((await live({ action: "start" })).status).toBe(200);
    expect((await live({ action: "next", maxOrder: 3 })).status).toBe(200);
    expect((await live({ action: "resetSession", sessionId })).status).toBe(200);
    expect((await live({ action: "start" })).status).toBe(200);
    await settled("start", 3);
    const now = (await liveStateOf(process.env, eventId))!.item_actuals;
    for (const [id, t] of Object.entries(bTimes)) expect(now[id], "the other show's cue time is unchanged").toEqual(t);
    expect(Object.keys(now), "the other show's 2 cues plus the one cue the restarted show is on").toHaveLength(3);
  });
});
