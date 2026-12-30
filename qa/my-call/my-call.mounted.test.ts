// @vitest-environment node
import { brokenWords } from "../legibility";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// M01–M06, mounted: the REAL My call page (StrictMode, real mutation tracker, identity and offline-cache primitives, real toast) behind a controlled transport. Reads can be held, failed,
// malformed or hung; writes reach the fixture's REAL command parser and handler over the in-memory model. NOT a database, RLS, router or realtime proof.
const SHOTS = process.env.M_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry.tsx"), path.join(__dirname, "../readiness/fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Row = Record<string, unknown>;
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ANA = U(9005);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => ago(-min);
const errorsOf = new WeakMap<Page, string[]>();
async function open(cfg: Record<string, unknown> = {}, size = { width: 1100, height: 1000 }, clock = false, within?: BrowserContext): Promise<Page> {
  const page = within ? await within.newPage() : await browser!.newPage({ viewport: size });
  if (within) await page.setViewportSize(size);
  if (clock) await page.clock.install();
  const errs: string[] = []; errorsOf.set(page, errs);
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ userId: ANA, role: "viewer", scripted: true, ...cfg }))}`);
  return page;
}
const my = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__my.${e}`) as Promise<T>;
const h = <T = unknown>(p: Page, e: string) => p.evaluate(`window.__h.${e}`) as Promise<T>;
const next = (p: Page) => p.locator("[data-next-call]");
const other = (p: Page, n: number) => p.locator(`[data-other-call="${U(n)}"]`);
const press = (p: Page, name: string | RegExp, scope?: ReturnType<Page["locator"]>) => (scope ?? p).getByRole("button", { name }).click();
const posts = (p: Page) => my<{ op: string; assignmentId: string; response?: string; callVersion?: number }[]>(p, "state.posts");
const switchEvent = (p: Page, e: string) => p.evaluate((x) => (window as unknown as { __setEvent: (e: string) => void }).__setEvent(x), e);
const storageKeys = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("my-call")));
const shot = async (p: Page, name: string) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };

describe("controls: the normal personal page", () => {
  it("an own invitation shows the response controls, the calendar link that does not accept, and the event it belongs to", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await next(p).waitFor();
    await expect(next(p).getByRole("button", { name: /^Accept/ })).toBeVisible();
    await expect(p.locator("[data-calendar]")).toContainText("doesn't accept");
    await expect(next(p)).toContainText("Role event-1");
    await expect(p.locator("[data-read-at]")).toContainText("Up to date");
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("known-empty states stay: no linked call, and linked with no upcoming call", async (ctx) => {
    if (SKIP(ctx)) return;
    const a = await open({ linked: false, calls: [] });
    await expect(a.getByText("No call is linked to your account")).toBeVisible();
    const b = await open({ calls: [] });
    await expect(b.getByText("You have no upcoming call")).toBeVisible();
    await expect(b.locator("[data-read-failed], [data-stale]")).toHaveCount(0);
  });
});

describe("M01: the view belongs to the account AND the event", () => {
  it("switching event hides the old call at once, shows only the new event's answer, and ignores the old event's late answer", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(next(p)).toContainText("Role event-1");
    await my(p, "state.mode = 'hold'");
    await switchEvent(p, "event-2");
    await expect(next(p)).toHaveCount(0);
    await expect(p.getByRole("button", { name: /^Accept/ })).toHaveCount(0);
    await expect(p.getByText("Loading your call…")).toBeVisible();
    await my(p, "state.reads.length").then(async (n) => { expect(n).toBeGreaterThanOrEqual(2); });
    const idx = await my<number>(p, "state.reads.map((r) => r.event).lastIndexOf('event-2')");
    await my(p, `answer(${idx})`);
    await expect(next(p)).toContainText("Role event-2");
    await expect(next(p)).not.toContainText("event-1");
    // a late answer for event 1 (a poll started before the switch) is ignored
    const old = await my<number>(p, "state.reads.map((r) => r.event).indexOf('event-1')");
    await my(p, `answer(${old})`).catch(() => {});
    await p.waitForTimeout(100);
    await expect(next(p)).toContainText("Role event-2");
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("a failed read of the new event never leaves the old event's call on screen", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(next(p)).toContainText("Role event-1");
    await my(p, "state.mode = 'offline'");
    await switchEvent(p, "event-2");
    await expect(p.getByText("Couldn't load your call")).toBeVisible();
    await expect(next(p)).toHaveCount(0);
    await expect(p.getByText("event-1")).toHaveCount(0);
  });
  it("another account or a sign-out clears the view at once", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(next(p)).toContainText("Role event-1");
    await my(p, "state.mode = 'hold'");
    await h(p, "setUser('00000000-0000-4000-8000-000000009099')");
    await expect(next(p)).toHaveCount(0);
    await h(p, "setUser(null)");
    await expect(p.getByText("Sign in to see your call")).toBeVisible();
    await expect(next(p)).toHaveCount(0);
  });
  it("an answer in flight is not cancelled by a change of event, and its outcome never appears under the new event", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await next(p).waitFor();
    await my(p, "state.holdPost = true");
    await press(p, /^Accept/, next(p));
    await expect.poll(async () => (await posts(p)).length).toBe(1);
    await switchEvent(p, "event-2");
    await expect(next(p)).toContainText("Role event-2");
    await expect(p.locator("[data-mutation-notices]")).toHaveCount(0);
    await my(p, "releasePost()");
    await p.waitForTimeout(200);
    await expect(p.locator("[data-call-result]")).toHaveCount(0);
    await expect(p.locator("[data-mutation-notices]")).toHaveCount(0);
    await expect(p.getByText(/cancel/i)).toHaveCount(0);
    expect(await posts(p)).toHaveLength(1); // sent once, never resent, never sent to event 2
    expect(errorsOf.get(p)).toEqual([]);
  });
});

describe("M02: honest freshness and recovery", () => {
  it("a failed poll keeps the same event's call, labels it stale, offers Try again, and recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, true);
    await expect(next(p)).toContainText("Role event-1");
    await expect(p.locator("[data-read-at]")).toContainText("Up to date");
    await my(p, "state.mode = 'offline'");
    await p.clock.runFor(31_000);
    await expect(p.locator("[data-stale]")).toContainText("may have changed");
    await expect(p.locator("[data-stale]")).toContainText("couldn't be reached");
    await expect(p.locator("[data-read-at]")).toHaveCount(0);
    await expect(next(p)).toContainText("Role event-1");
    await my(p, "state.mode = 'normal'");
    await p.locator("[data-stale]").getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-stale]")).toHaveCount(0);
    await expect(p.locator("[data-read-at]")).toBeVisible();
  });
  for (const mode of ["hang", "hangBody"]) it(`a poll whose ${mode === "hang" ? "answer" : "body"} never arrives ends at the deadline as a timeout`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, true);
    await expect(next(p)).toContainText("Role event-1");
    await my(p, `state.mode = '${mode}'`);
    await p.clock.runFor(31_000);
    await p.clock.runFor(15_000);
    await expect(p.locator("[data-stale]")).toContainText("took too long");
  });
  it("first load that fails says so (not 'no call') and recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ mode: "offline" });
    await expect(p.getByText("Couldn't load your call")).toBeVisible();
    await expect(p.getByText("not “no call”")).toBeVisible();
    await expect(p.getByText("You have no upcoming call")).toHaveCount(0);
    await my(p, "state.mode = 'normal'");
    await p.getByRole("button", { name: "Try Again" }).click();
    await expect(next(p)).toContainText("Role event-1");
  });
  it("with a saved copy and an unreachable server: the copy is labelled with its age, read-only with a reason, and Try again recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const c = await browser!.newContext();
    const first = await open({}, undefined, false, c);
    await expect(next(first)).toContainText("Role event-1");
    expect((await storageKeys(first)).length).toBe(1);
    const q = await open({ mode: "offline" }, undefined, false, c);
    await expect(q.locator("[data-offline-age]")).toContainText("copy saved");
    await expect(q.locator("[data-offline-age]")).toContainText("can read it but not answer");
    await expect(next(q)).toContainText("Role event-1");
    await expect(next(q).getByRole("button", { name: /^Accept/ })).toBeDisabled();
    await expect(next(q)).toContainText("old copy");
    await my(q, "state.mode = 'normal'");
    await q.locator("[data-offline-age]").getByRole("button", { name: "Try again" }).click();
    await expect(q.locator("[data-offline-age]")).toHaveCount(0);
    await expect(next(q).getByRole("button", { name: /^Accept/ })).toBeEnabled();
    expect(errorsOf.get(q)).toEqual([]);
    await c.close();
  });
  for (const status of [401, 403, 404]) it(`a ${status} refusal clears the view and the saved copy`, async (ctx) => {
    if (SKIP(ctx)) return;
    const c = await browser!.newContext();
    const first = await open({}, undefined, false, c);
    await expect(next(first)).toContainText("Role event-1");
    const q = await open({ mode: "status", bad: status }, undefined, false, c);
    await expect(q.getByText("No access")).toBeVisible();
    await expect(next(q)).toHaveCount(0);
    expect(await storageKeys(q)).toEqual([]);
    await c.close();
  });
  it("calls not set up is its own state, not 'no call'", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ mode: "bad", bad: { ok: true, enabled: false } });
    await expect(p.getByText("Calls aren't set up on this database yet")).toBeVisible();
    await expect(p.getByText("You have no upcoming call")).toHaveCount(0);
  });
  it("an unknown outcome is shown as unknown, is never resent on its own, and a second press is blocked", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, true);
    await next(p).waitFor();
    await my(p, "state.holdPost = true");
    await press(p, /^Accept/, next(p));
    await expect.poll(async () => (await posts(p)).length).toBe(1);
    await expect(next(p).getByRole("button", { name: /^Accept/ })).toBeDisabled();
    await p.clock.runFor(180_000);
    await expect(p.locator("[data-mutation-notices]")).toBeVisible();
    expect(await posts(p)).toHaveLength(1);
    expect(await p.locator("main").innerText()).not.toMatch(/cancelled/i);
  });
});

describe("M03: every owned call can be answered", () => {
  const calls = [
    { n: 10, state: "acknowledged", owed: null, response: "accepted", issued: 1, acked: 1, role: "Camera 1", location: "Door A" },
    { n: 11, state: "invited", owed: "accept", role: "Camera 2", location: "Door B" },
    { n: 12, state: "issued", owed: "acknowledge", response: "accepted", issued: 1, role: "Camera 3", location: "Door C", version: 1 },
    { n: 13, state: "declined", owed: null, response: "declined", role: "Camera 4", location: "Door D" },
  ];
  it("the next call stays first; each other call shows its own time, place and state with its own response, even while an earlier call is acknowledged", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ calls });
    await expect(next(p)).toContainText("Camera 1");
    await expect(next(p).getByRole("button")).toHaveCount(0); // nothing owed on the first
    await expect(other(p, 11)).toContainText("Door B");
    await expect(other(p, 11)).toContainText("Invited, no answer yet");
    await expect(other(p, 11).getByRole("button", { name: "Accept: Camera 2" })).toBeVisible();
    await expect(other(p, 11).getByRole("button", { name: "Decline: Camera 2" })).toBeVisible();
    await expect(other(p, 12).getByRole("button", { name: "Acknowledge: Camera 3" })).toBeVisible();
    await expect(other(p, 13).getByRole("button")).toHaveCount(0); // declined: nothing to answer
    await expect(other(p, 13)).toContainText("Declined");
  });
  it("answering the later invitation sends THAT assignment and THAT call version (real handler); the neighbour is unaffected; feedback is independent", async (ctx) => {
    if (SKIP(ctx)) return;
    const req: Row = { id: U(1), event_id: "event-1", kind: "role", scope_level: "event", scope_id: null, title: "Camera", quantity: 3, criticality: "critical", department: "Video", owner_name: "Sam", owner_user_id: null, details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null };
    const a = (n: number, o: Row): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(1), label: `Camera ${n}`, person_id: U(800), mode: "internal", call_version: 1, version: 1, invited_at: ago(5), created_at: ago(500), removed_at: null, ...o });
    const seed = { requirements: [req], people: [{ id: U(800), event_id: "event-1", name: "Ana", user_id: ANA, version: 1 }], requirement_assignments: [
      a(10, { call_time: ahead(60), call_location: "Door A", release_time: ahead(600), response: "accepted", issued_version: 1, acknowledged_version: 1 }),
      a(11, { call_time: ahead(120), call_location: "Door B", release_time: ahead(600), call_version: 4 }),
      a(12, { call_time: ahead(180), call_location: "Door C", release_time: ahead(600), response: "accepted", issued_version: 1 })] };
    const p = await open({ scripted: false, seed });
    await expect(next(p)).toContainText("Door A");
    await press(p, /^Accept/, other(p, 11));
    await expect(other(p, 11).locator("[data-call-result]")).toContainText("Accepted");
    const log = await h<{ method: string; body: Row | null; status: number }[]>(p, "log()");
    const sent = log.filter((x) => x.method === "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ op: "call.respond", assignmentId: U(11), response: "accepted", callVersion: 4 });
    expect(sent[0].status).toBe(200);
    const rows = await h<Row[]>(p, "rows('requirement_assignments')");
    expect(rows.find((r) => r.id === U(11))).toMatchObject({ response: "accepted", call_version: 4 });
    expect(rows.find((r) => r.id === U(12))?.acknowledged_version ?? null).toBeNull();
    await expect(other(p, 12).locator("[data-call-result]")).toHaveCount(0);
    await expect(other(p, 12).getByRole("button", { name: /^Acknowledge/ })).toBeEnabled();
  });
  it("a double press sends once; a decline and an acknowledgement on two calls go out independently", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ calls });
    await my(p, "state.holdPost = true");
    const accept = other(p, 11).getByRole("button", { name: "Accept: Camera 2" });
    await accept.evaluate((b: HTMLElement) => { b.click(); b.click(); });
    await press(p, "Acknowledge: Camera 3", other(p, 12));
    await expect.poll(async () => (await posts(p)).length).toBe(2);
    const sent = await posts(p);
    expect(sent.filter((x) => x.assignmentId === U(11))).toHaveLength(1);
    expect(sent.find((x) => x.assignmentId === U(12))).toMatchObject({ op: "call.acknowledge", callVersion: 1 });
  });
});

describe("M04: validate before render and before keeping a copy", () => {
  const good = { ok: true, enabled: true };
  const bads: Record<string, unknown> = {
    okEnabledOnly: good,
    okOnly: { ok: true },
    notJson: "<html>gateway</html>",
    wrongUser: { __user: "someone-else" },
    noCalls: { __drop: "calls" },
    noAssignments: { __drop: "assignments" },
    noEssentials: { __drop: "essentials" },
    callsNotArray: { __set: ["calls", {}] },
    callNoRole: { __callRole: true },
    callBadState: { __set: ["next", { assignmentId: "x", requirementId: "y", role: "r", department: null, callTime: null, callLocation: null, releaseTime: null, state: "nonsense", responseOwed: null, change: null }] },
    callWithoutAssignment: { __orphan: true },
    badServerNow: { __set: ["serverNow", "not a date"] },
    essentialBadShape: { __set: ["essentials", [{ key: "access" }]] },
  };
  for (const [name, spec] of Object.entries(bads)) it(`malformed live answer "${name}": no crash, recoverable error, never "no call", nothing kept on the device`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ scripted: true, mode: "offline" });
    await expect(p.getByText("Couldn't load your call")).toBeVisible();
    const built = await my<Record<string, any>>(p, "body('event-1')"); // eslint-disable-line @typescript-eslint/no-explicit-any
    let payload: unknown = spec;
    if (spec && typeof spec === "object" && Object.keys(spec).some((k) => k.startsWith("__"))) {
      const b = { ...built } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      const s = spec as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (s.__user) b.userId = s.__user;
      if (s.__drop) delete b[s.__drop];
      if (s.__set) b[s.__set[0]] = s.__set[1];
      if (s.__callRole) b.calls = [{ ...b.calls[0], role: 7 }];
      if (s.__orphan) b.assignments = [];
      payload = b;
    }
    await p.evaluate(([bad]) => { const m = (window as unknown as { __my: { state: { mode: string; bad: unknown } } }).__my; m.state.mode = "bad"; m.state.bad = bad; }, [payload]);
    await p.getByRole("button", { name: "Try Again" }).click();
    await expect(p.getByText("Couldn't load your call")).toBeVisible();
    await expect(p.getByText("You have no upcoming call")).toHaveCount(0);
    await expect(p.getByText("No call is linked to your account")).toHaveCount(0);
    await expect(next(p)).toHaveCount(0);
    expect(await storageKeys(p)).toEqual([]);
    expect(errorsOf.get(p)).toEqual([]);
    await p.evaluate(() => { (window as unknown as { __my: { state: { mode: string } } }).__my.state.mode = "normal"; });
    await p.getByRole("button", { name: "Try Again" }).click();
    await expect(next(p)).toContainText("Role event-1");
  });
  it("a malformed refresh keeps the same context's last good call, labelled stale, and does not overwrite the saved copy", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({}, undefined, true);
    await expect(next(p)).toContainText("Role event-1");
    const before = await p.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.includes("my-call")))));
    await p.evaluate(() => { const m = (window as unknown as { __my: { body: (e: string) => Record<string, unknown>; state: { mode: string; bad: unknown } } }).__my; const b = m.body("event-1"); delete b.calls; m.state.mode = "bad"; m.state.bad = b; });
    await p.clock.runFor(31_000);
    await expect(p.locator("[data-stale]")).toContainText("incomplete");
    await expect(next(p)).toContainText("Role event-1");
    const after = await p.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.includes("my-call")))));
    expect(after).toBe(before);
  });
  it("a bad saved copy is rejected (not drawn, no 'no call'); a valid one still works", async (ctx) => {
    if (SKIP(ctx)) return;
    const c = await browser!.newContext();
    const first = await open({}, undefined, false, c);
    await expect(next(first)).toContainText("Role event-1");
    await first.evaluate(() => { for (const k of Object.keys(localStorage).filter((x) => x.includes("my-call"))) { const v = JSON.parse(localStorage.getItem(k)!); v.data = { ok: true, enabled: true, serverNow: v.data.serverNow }; localStorage.setItem(k, JSON.stringify(v)); } });
    const q = await open({ mode: "offline" }, undefined, false, c);
    await expect(q.getByText("Couldn't load your call")).toBeVisible();
    await expect(q.locator("[data-offline-age]")).toHaveCount(0);
    await expect(q.getByText("You have no upcoming call")).toHaveCount(0);
    expect(errorsOf.get(q)).toEqual([]);
    await c.close();
  });
  for (const briefing of ["bad", "e500", "hang"]) it(`the nested briefing read ("${briefing}") is a failure with Try again, never "nothing changed", and recovers`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ briefing }, undefined, briefing === "hang");
    if (briefing === "hang") await p.clock.runFor(15_000);
    await expect(p.locator("[data-briefing-failed]")).toContainText("not “nothing”");
    await expect(next(p)).toBeVisible(); // the call itself is not affected
    await my(p, "state.briefing = 'ok'");
    await p.locator("[data-briefing-failed]").getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-briefing]")).toContainText("Nothing changed since you last acknowledged.");
    expect(errorsOf.get(p)).toEqual([]);
  });
});

describe("M05: an answer is fenced to the call that was on screen (real command handler over the model)", () => {
  const req = (n: number): Row => ({ id: U(n), event_id: "event-1", kind: "role", scope_level: "event", scope_id: null, title: "Camera 1", quantity: 1, criticality: "critical", department: "Video", owner_name: "Sam", owner_user_id: null, details: {}, source_unknown: false, version: 1, created_at: ago(600), updated_at: ago(600), removed_at: null });
  const asg = (o: Row = {}): Row => ({ id: U(10), event_id: "event-1", requirement_id: U(1), label: "Ana Crew", person_id: U(800), mode: "internal", call_time: ahead(120), call_location: "Stage door", release_time: ahead(600), call_version: 1, version: 1, invited_at: ago(5), created_at: ago(500), removed_at: null, ...o });
  const seed = { requirements: [req(1)], people: [{ id: U(800), event_id: "event-1", name: "Ana Crew", user_id: ANA, version: 1 }], requirement_assignments: [asg()] };
  const dbRow = (p: Page) => h<Row[]>(p, "rows('requirement_assignments')").then((r) => r[0]);
  const sentOps = (p: Page) => h<{ method: string; body: Row | null; status: number }[]>(p, "log()").then((l) => l.filter((x) => x.method === "POST"));
  it("displayed v1 against current v2: no response is written, the fresh details are shown for review, nothing is resubmitted, and a deliberate second answer then succeeds", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ scripted: false, seed });
    await expect(next(p)).toContainText("Stage door");
    // the call changes after the screen was read (someone edits time and place); the screen still shows v1
    await h(p, `mutate('requirement_assignments', '${U(10)}', { call_version: 2, version: 2, call_location: 'NEW DOOR', call_time: '${ahead(240)}' })`);
    await press(p, /^Accept/, next(p));
    await expect(next(p).locator("[data-call-result]")).toContainText("changed since you opened it");
    const row = await dbRow(p);
    expect(row.response ?? null).toBeNull();
    expect(row.call_version).toBe(2);
    let ops = await sentOps(p);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ status: 409, body: { op: "call.respond", callVersion: 1 } });
    await expect(next(p)).toContainText("NEW DOOR"); // fresh details shown for explicit review
    await p.waitForTimeout(300);
    expect(await sentOps(p)).toHaveLength(1); // never resubmitted automatically
    await press(p, /^Accept/, next(p));
    await expect.poll(async () => (await dbRow(p)).response).toBe("accepted");
    ops = await sentOps(p);
    expect(ops).toHaveLength(2);
    expect(ops[1]).toMatchObject({ status: 200, body: { callVersion: 2 } });
    expect(errorsOf.get(p)).toEqual([]);
  });
  it("the version on the request is the one that was read (no default to the latest)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ scripted: false, seed: { ...seed, requirement_assignments: [asg({ call_version: 3, version: 3 })] } });
    await press(p, /^Decline/, next(p));
    await expect.poll(async () => (await dbRow(p)).response).toBe("declined");
    expect((await sentOps(p))[0].body).toMatchObject({ op: "call.respond", assignmentId: U(10), response: "declined", callVersion: 3 });
  });
});

describe("F1: after a changed-call refusal the screen does not claim details it has not received", () => {
  const req = (n: number): Row => ({ id: U(n), event_id: "event-1", kind: "role", scope_level: "event", scope_id: null, title: "Camera 1", quantity: 1, criticality: "critical", department: "Video", owner_name: "Sam", owner_user_id: null, details: {}, source_unknown: false, version: 1, created_at: ago(900), removed_at: null });
  const a = (n: number, o: Row = {}): Row => ({ id: U(n), event_id: "event-1", requirement_id: U(1), label: `Camera ${n}`, person_id: U(800), mode: "internal", call_version: 1, version: 1, invited_at: ago(5), created_at: ago(500), removed_at: null, call_time: ahead(n), call_location: n === 10 ? "Stage door" : "Door B", release_time: ahead(900), ...o });
  const seed = { requirements: [req(1)], people: [{ id: U(800), event_id: "event-1", name: "Ana", user_id: ANA, version: 1 }], requirement_assignments: [a(10, { call_time: ahead(60) }), a(11, { call_time: ahead(120) })] };
  const posts = (p: Page) => h<{ method: string; body: Row | null; status: number }[]>(p, "log()").then((l) => l.filter((x) => x.method === "POST"));
  const change = (p: Page) => h(p, `mutate('requirement_assignments', '${U(10)}', { call_version: 2, version: 2, call_location: 'NEW DOOR' })`);
  const accept = (p: Page) => next(p).getByRole("button", { name: /^Accept/ });
  const result = (p: Page) => next(p).locator("[data-call-result]");
  const refuse = async (p: Page) => { await change(p); await my(p, "state.meMode = 'hold'"); await press(p, /^Accept/, next(p)); };
  it("while the fresh read is held: says the answer was NOT recorded and details are being fetched, the old details are not called new, this call cannot be answered again, a neighbour still can; then the fresh read recovers", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ scripted: false, seed });
    await expect(next(p)).toContainText("Stage door");
    await refuse(p);
    await expect(result(p)).toContainText("changed since you opened it");
    await expect(result(p)).toContainText("NOT recorded");
    await expect(result(p)).toContainText("Fetching the current details");
    expect(await result(p).innerText()).not.toContain("now shown above");
    await expect(next(p)).toContainText("Stage door"); // still the old details: honestly labelled as old
    await expect(next(p)).not.toContainText("NEW DOOR");
    await expect(accept(p)).toBeDisabled();
    await expect(next(p)).toContainText("paused until its current details have arrived");
    await expect(other(p, 11).getByRole("button", { name: /^Accept/ })).toBeEnabled(); // an unrelated call keeps its own actions
    await p.waitForTimeout(300);
    expect(await posts(p)).toHaveLength(1); // one POST, no auto-resend
    expect((await posts(p))[0]).toMatchObject({ status: 409, body: { callVersion: 1 } });
    await my(p, "state.meMode = 'normal'"); await my(p, "releaseMe()");
    await expect(next(p)).toContainText("NEW DOOR");
    await expect(result(p)).toContainText("current details are now shown above");
    await expect(accept(p)).toBeEnabled();
    expect(await posts(p)).toHaveLength(1);
    await accept(p).click();
    await expect.poll(async () => (await posts(p)).length).toBe(2);
    expect((await posts(p))[1]).toMatchObject({ status: 200, body: { op: "call.respond", assignmentId: U(10), callVersion: 2 } });
    expect(errorsOf.get(p)).toEqual([]);
  });
  for (const mode of ["fail", "bad", "refuse"]) it(`while the fresh read ${mode === "fail" ? "fails" : mode === "bad" ? "is malformed" : "is refused (403)"}: honest recovery wording, still blocked, read-only Try again, nothing resent; recovery unblocks with the fresh version`, async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ scripted: false, seed });
    await change(p); await my(p, `state.meMode = '${mode}'`);
    await press(p, /^Accept/, next(p));
    if (mode === "refuse") { await expect(p.getByText("No access")).toBeVisible(); await expect(next(p)).toHaveCount(0); await expect(p.getByRole("button", { name: "Accept" })).toHaveCount(0); }
    else {
      await expect(result(p)).toContainText("could not be fetched yet");
      await expect(result(p)).toContainText("NOT recorded");
      await expect(next(p)).toContainText("Stage door");
      await expect(accept(p)).toBeDisabled();
      await expect(p.locator("[data-stale]")).toBeVisible();
      await my(p, "state.meMode = 'normal'");
      await p.locator("[data-stale]").getByRole("button", { name: "Try again" }).click();
      await expect(next(p)).toContainText("NEW DOOR");
      await expect(accept(p)).toBeEnabled();
      await accept(p).click();
      await expect.poll(async () => (await posts(p)).length).toBe(2);
      expect((await posts(p))[1]).toMatchObject({ status: 200, body: { callVersion: 2 } });
    }
    expect((await posts(p)).filter((x) => x.status === 409)).toHaveLength(1);
    expect(errorsOf.get(p)).toEqual([]);
  });
});

/** Every text-bearing element and control must lie inside the viewport (and inside its card), not be clipped by its own box, and not be tiny. */
async function containment(p: Page) {
  return p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad: string[] = [];
    const els = document.querySelectorAll("main > div.flex-1 :is(h1,h2,h3,h4,p,li,span,label,button,a,summary,select,strong,div[role=alert],div[role=status])");
    for (const el of Array.from(els)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (el.closest(".sr-only")) continue;
      const name = `${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 28)}`;
      if (r.left < -0.5 || r.right > vw + 0.5) bad.push(`outside viewport ${name} [${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
      const card = el.closest("[data-next-call],[data-other-call],[data-briefing],[data-horizon],[data-essential],[data-my-appearance]");
      if (card && card !== el && r.right > card.getBoundingClientRect().right + 1) bad.push(`outside card ${name}`);
      const s = getComputedStyle(el);
      if (s.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1) bad.push(`clipped ${name}`);
      if (parseFloat(s.fontSize) < 11) bad.push(`small text ${name}`);
    }
    if (document.documentElement.scrollWidth > vw + 1) bad.push(`page scrolls sideways ${document.documentElement.scrollWidth} > ${vw}`);
    return bad;
  });
}
describe("M06: text containment", () => {
  const calls = [
    { n: 10, state: "invited", owed: "accept" },
    { n: 11, state: "invited", owed: "accept" },
    { n: 12, state: "issued", owed: "acknowledge", response: "accepted", issued: 1 },
  ];
  for (const [w, hgt] of [[320, 700], [390, 844], [1024, 600], [1200, 750]] as const) for (const big of [false, true]) {
    it(`${w}x${hgt}${big ? " at 200% text" : ""}: long role, place, changes, briefing, essentials, notices and buttons stay inside`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ long: true, changes: true, calls, briefing: "items" }, { width: w, height: hgt }, false);
      await next(p).waitFor();
      if (big) await p.addStyleTag({ content: "html{font-size:200% !important}" });
      await expect(p.locator("[data-briefing]")).toContainText("BBBB");
      await expect(other(p, 11)).toBeVisible();
      await press(p, /^Accept/, next(p)); // a response notice with long text
      await p.waitForTimeout(500);
      await my(p, "state.mode = 'offline'");
      await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      const bad = await containment(p);
      await shot(p, `my-call-${w}x${hgt}${big ? "-200" : ""}`);
      expect(bad.slice(0, 12)).toEqual([]);
      expect([...new Set(await brokenWords(p))], "no word is split across lines").toEqual([]);
      expect(errorsOf.get(p)).toEqual([]);
    });
  }
});
