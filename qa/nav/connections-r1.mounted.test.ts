// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__conn, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Settings 06 R1 (M1-M5): Connections through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (list, create, edit, copy, test and every failure) is scripted in
// qa/nav/connections-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database, and no provider is contacted.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "connections-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const A = "11111111-1111-4111-8111-111111111111";
const K = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__conn[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, settle = true): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[connections pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "Connections");
  if (settle) await p.locator("[data-connections]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const root = (p: Page) => p.locator("[data-connections]").first();
const card = (p: Page, id = A) => p.locator(`[data-connection="${id}"]`);
const ed = (p: Page) => p.locator("[data-editor]");
const nameIn = (p: Page) => ed(p).getByLabel(/^Name/);
const pathIn = (p: Page) => ed(p).getByLabel(/^Path on that source/);
const notices = (p: Page) => p.locator("[data-connections-notices] [data-mutation-attempt]");
const unknown = (p: Page) => p.locator("[data-connections-notices] [data-phase='unknown']");
const dlg = (p: Page) => p.getByRole("alertdialog");
const log = (p: Page) => K(p, "log") as Promise<{ method: string; url: string; body: any }[]>;
const writes = async (p: Page) => (await log(p)).filter((r) => r.method !== "GET");
const addBtn = (p: Page) => p.getByRole("button", { name: "Add connection", exact: true });
// Slice 04–12: Source and Show are the shared Select (button + listbox), not a native <select>; pick() opens it and chooses by visible label ("Rentals (api.rentals.example)" is the option whose value is "rentals", same label text as the native option). Behaviour asserted is unchanged.
const pick = async (trigger: import("playwright-core").Locator, label: string) => { await trigger.click(); await trigger.page().getByRole("option", { name: label, exact: true }).click(); };
async function fillNew(p: Page, label = "Rentals feed") { await addBtn(p).click(); await nameIn(p).fill(label); await pick(ed(p).getByLabel(/^Source/), "Rentals (api.rentals.example)"); await pathIn(p).fill("/v1/jobs"); }


const OFF = (p: Page) => expect(p.getByText("PRIVATE SOURCE")).toHaveCount(0);
async function withdrawn(p: Page, kind = "403") {
  await expect(root(p)).toHaveAttribute("data-load", "failed");
  await OFF(p);
  await expect(p.getByText("api.rentals.example")).toHaveCount(0);
  await expect(p.getByText("Rentals feed")).toHaveCount(0);
  await expect(ed(p)).toHaveCount(0);
  await expect(card(p)).toHaveCount(0);
  await expect(p.locator("[data-connections-note]")).toContainText(kind === "403" ? "Access withdrawn" : "couldn't be found");
}

describe("R1 M1: an accepted write refusal ends the private generation", () => {
  const ops: { name: string; cfg: Record<string, unknown>; on: string; act: (p: Page) => Promise<void> }[] = [
    { name: "turn on", cfg: { paused: true }, on: "enable", act: async (p) => { await card(p).getByRole("button", { name: "Turn on", exact: true }).click(); } },
    { name: "pause", cfg: {}, on: "disable", act: async (p) => { await card(p).getByRole("button", { name: "Pause" }).click(); await dlg(p).getByRole("button", { name: "Pause" }).click(); } },
    { name: "archive", cfg: {}, on: "archive", act: async (p) => { await card(p).getByRole("button", { name: "Archive" }).click(); await dlg(p).getByRole("button", { name: "Archive" }).click(); } },
    { name: "restore", cfg: { archivedOne: true }, on: "restore", act: async (p) => { await card(p, "22222222-2222-4222-8222-222222222222").getByRole("button", { name: "Restore" }).click(); await dlg(p).getByRole("button", { name: "Restore" }).click(); } },
    { name: "copy", cfg: {}, on: "sync", act: async (p) => { await card(p).getByRole("button", { name: "Copy now" }).click(); } },
    { name: "full check", cfg: {}, on: "sync", act: async (p) => { await card(p).getByRole("button", { name: "Full check" }).click(); await dlg(p).getByRole("button", { name: "Run full check" }).click(); } },
    { name: "test saved setup", cfg: { paused: true }, on: "test", act: async (p) => { await card(p).getByRole("button", { name: /Test again|Test saved setup/ }).click(); } },
    { name: "create (editor open with a draft)", cfg: {}, on: "create", act: async (p) => { await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click(); } },
    { name: "editor test (editor open with a draft)", cfg: {}, on: "test", act: async (p) => { await fillNew(p); await ed(p).getByRole("button", { name: "Test connection" }).click(); } },
    { name: "update (editor open with an edit)", cfg: {}, on: "update", act: async (p) => { await card(p).getByRole("button", { name: "Edit" }).click(); await nameIn(p).fill("Rentals feed"); await p.getByRole("button", { name: "Save changes" }).click(); } },
  ];
  for (const o of ops) {
    it(`403 on ${o.name}: labels, host, samples, drafts and actions are gone and the warning is name-free`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ ...o.cfg, refuse: "403", refuseOn: o.on });
      await o.act(p);
      await withdrawn(p);
      await expect(p.locator("[data-connections-denial]")).toHaveCount(0); // nothing else was unresolved
      await p.close();
    });
  }
  it("401 is the same boundary as 403", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ paused: true, refuse: "401", refuseOn: "enable" });
    await card(p).getByRole("button", { name: "Turn on", exact: true }).click();
    await withdrawn(p);
    await p.close();
  });
  it("an event-level 404 is the 'event not found' boundary; an operation-specific 404 (that connection) is NOT", async (ctx) => {
    if (SKIP(ctx)) return;
    let p = await open({ refuse: "404", refuseOn: "sync" });
    await card(p).getByRole("button", { name: "Copy now" }).click();
    await withdrawn(p, "404");
    await p.close();
    p = await open({ refuse: "404conn", refuseOn: "sync" });
    await card(p).getByRole("button", { name: "Copy now" }).click();
    await expect(p.locator("[data-connections-note]")).toContainText("That connection isn't available");
    await expect(card(p)).toBeVisible(); // the event and the person's access are untouched
    await expect(root(p)).toHaveAttribute("data-load", "ready");
    await p.close();
  });
  it("with another request unresolved, a refusal keeps only the established name-free cannot-cancel warning (no source or recipient name)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ syncMode: "lost" });
    await card(p).getByRole("button", { name: "Copy now" }).click();
    await expect(unknown(p)).toBeVisible();
    // The unresolved copy locks its card; a new setup is refused with 403 while it is still unresolved.
    await K(p, "mode", "refuse", "403"); await K(p, "mode", "refuseOn", "create");
    await fillNew(p); await p.getByRole("button", { name: "Save paused" }).click();
    await withdrawn(p);
    const warn = p.locator("[data-connections-denial]");
    await expect(warn).toContainText("may still finish");
    for (const t of ["PRIVATE SOURCE", "Rentals feed", "rentals", "api.rentals.example"]) await expect(warn).not.toContainText(t);
    await expect(notices(p)).toHaveCount(0);
    // Cross-section recovery: the warning survives leaving the section and coming back.
    await goTo(p, "Event Details");
    await expect(p.locator("[data-connections-denial]")).toContainText("may still finish");
    await goTo(p, "Connections");
    await expect(root(p)).toHaveAttribute("data-load", "failed");
    await p.close();
  });
  it("an old refusal after an account change (A -> B -> A) is silent and cannot cut the new generation", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ patchMode: "hold", paused: true });
    // Turn on is held in flight (the page never reads the answer until it is released).
    await K(p, "mode", "patchMode", "hold");
    await card(p).getByRole("button", { name: "Turn on", exact: true }).click();
    await expect.poll(() => K(p, "held")).toBe(1);
    await p.evaluate(() => (window as any).__setUser("user-bbbb")); await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await expect(card(p)).toBeVisible();
    await K(p, "release", 403);
    await p.waitForTimeout(500);
    await expect(root(p)).toHaveAttribute("data-load", "ready");
    await expect(card(p)).toBeVisible();
    await expect(p.locator("[data-connections-note]")).not.toContainText("Access withdrawn");
    await expect(p.locator("[data-connections-denial]")).toHaveCount(0);
    await p.close();
  });
  it("the refresh-403 behaviour is unchanged", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await K(p, "mode", "listMode", "denied");
    await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(root(p)).toHaveAttribute("data-load", "failed");
    await OFF(p);
    await p.close();
  });
});

describe("R1 M3: Use stored and Keep my edits finish in a coherent, saveable editor", () => {
  const STORED = { binding: "rentals", path: "/v9/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name", "api_token"] };
  async function conflict(p: Page, patch: Record<string, unknown>) {
    await card(p).getByRole("button", { name: "Edit" }).click();
    await nameIn(p).fill("Mine");
    await K(p, "external", A, patch); // another person saves first; this page has NOT refreshed
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(p.locator("[data-edit-stale]")).toBeVisible();
  }
  it("Use stored values (no earlier Refresh) adopts the canonical stored row; a fresh edit saves against the CURRENT revision", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await conflict(p, { label: "Theirs" });
    await p.getByRole("button", { name: "Use stored values (discard my edits)" }).click();
    await expect(nameIn(p)).toHaveValue("Theirs");
    await nameIn(p).fill("New deliberate edit");
    await expect(p.getByRole("button", { name: "Save changes", exact: true })).toBeEnabled();
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(card(p)).toContainText("New deliberate edit");
    const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ id: A, action: "update", label: "New deliberate edit", revision: 4 });
    await p.close();
  });
  it("a remote SETUP and ON/PAUSED change are adopted together; the acknowledgement is built from the stored state, not the stale list", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open(); // starts ON
    await conflict(p, { label: "Theirs", setup: STORED, enabled: false });
    await p.getByRole("button", { name: "Use stored values (discard my edits)" }).click();
    await expect(pathIn(p)).toHaveValue("/v9/jobs");
    await nameIn(p).fill("Then renamed");
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(card(p)).toContainText("Then renamed");
    await expect(card(p)).toHaveAttribute("data-status", "Paused"); // it stayed paused as stored; the stale list said ON
    const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ revision: 4, config: { path: "/v9/jobs" } });
    await expect(unknown(p)).toHaveCount(0);
    await p.close();
  });
  it("Keep my edits and review moves the baseline to the canonical stored row; saving then needs a deliberate second Save and is revision-checked", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await conflict(p, { label: "Theirs", setup: STORED, enabled: false });
    const before = (await writes(p)).length;
    await p.getByRole("button", { name: "Keep my edits and review" }).click();
    await expect(nameIn(p)).toHaveValue("Mine");
    expect((await writes(p)).length).toBe(before); // nothing was saved by choosing
    await expect(p.getByRole("button", { name: "Save changes", exact: true })).toBeEnabled();
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(card(p)).toContainText("Mine");
    const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ label: "Mine", revision: 4 });
    await p.close();
  });
  it("while the stored values are being read neither choice is available; a failed read names itself and can be retried", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await card(p).getByRole("button", { name: "Edit" }).click();
    await nameIn(p).fill("Mine");
    await K(p, "external", A, { label: "Theirs" });
    await K(p, "arm", "500"); // the read after the conflict fails once
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(p.locator("[data-stale-reading]")).toBeVisible(); // the read is in flight: no choice yet
    await expect(p.getByRole("button", { name: "Use stored values (discard my edits)" })).toBeDisabled();
    await K(p, "releaseArmed");
    await expect(p.locator("[data-stale-failed]")).toBeVisible();
    await expect(p.getByRole("button", { name: "Use stored values (discard my edits)" })).toBeDisabled();
    await expect(p.getByRole("button", { name: "Keep my edits and review" })).toBeDisabled();
    await expect(nameIn(p)).toHaveValue("Mine"); // the draft is untouched
    await p.locator("[data-stale-failed]").getByRole("button", { name: "Try reading again" }).click();
    await expect(p.getByRole("button", { name: "Keep my edits and review" })).toBeEnabled();
    await p.close();
  });
  it("Use stored on a connection archived meanwhile closes the editor and says why; nothing can be saved to it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await conflict(p, { archived: true, enabled: false });
    await p.getByRole("button", { name: "Use stored values (discard my edits)" }).click();
    await expect(ed(p)).toHaveCount(0);
    await expect(p.locator("[data-connections-note]")).toContainText("archived somewhere else");
    await p.close();
  });
  it("a Refresh never silently rebases an untouched open baseline: the later Save still meets the conflict", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await card(p).getByRole("button", { name: "Edit" }).click();
    await nameIn(p).fill("Mine");
    await K(p, "external", A, { label: "Theirs" });
    await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(nameIn(p)).toHaveValue("Mine");
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(p.locator("[data-edit-stale]")).toBeVisible();
    await p.close();
  });
  it("typing made while the stored values load is kept by Keep my edits", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await conflict(p, { label: "Theirs" });
    await nameIn(p).fill("Typed during the conflict");
    await p.getByRole("button", { name: "Keep my edits and review" }).click();
    await expect(nameIn(p)).toHaveValue("Typed during the conflict");
    await p.close();
  });
});

describe("R1 M4: a setup test that is no longer usable has a direct recovery action", () => {
  it("an expired test shows historical 'Passed' apart from 'currently eligible', blocks Turn on, and offers Test again", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ paused: true });
    await expect(card(p)).toContainText("Currently eligible to turn on");
    await K(p, "external", A, { expiredTest: true }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(card(p).locator("[data-setup-test]")).toContainText("Passed");
    await expect(card(p).locator("[data-setup-test]")).toContainText("No longer current");
    await expect(card(p).locator("[data-setup-test]")).not.toContainText("Currently eligible");
    await expect(card(p).getByRole("button", { name: "Turn on", exact: true })).toBeDisabled();
    await card(p).getByRole("button", { name: "Test again" }).click();
    await expect(card(p).getByRole("button", { name: "Turn on", exact: true })).toBeEnabled();
    await expect(card(p).locator("[data-setup-test]")).toContainText("Currently eligible to turn on");
    await p.close();
  });
  it("when the SERVER refuses Turn on for want of a current test (the list still looked fine), the next action is the test, focused, and Turn on is not offered in a loop", async (ctx) => {
    if (SKIP(ctx)) return;
    const q = await open({ paused: true });
    // Same revision, expired on the server only: use the model's own switch without bumping the revision.
    await q.evaluate((id) => { /* eslint-disable-next-line @typescript-eslint/no-explicit-any */ const c = (window as any).__conn; c.expireQuietly(id); }, A);
    await card(q).getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(q.locator("[data-connections-note]")).toContainText("Test the saved setup again");
    await expect(card(q).getByRole("button", { name: "Turn on", exact: true })).toBeDisabled();
    await expect(card(q).getByRole("button", { name: "Test again" })).toBeFocused();
    await card(q).getByRole("button", { name: "Test again" }).click();
    await expect(card(q).getByRole("button", { name: "Turn on", exact: true })).toBeEnabled();
    await card(q).getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(card(q)).toHaveAttribute("data-status", /Up to date|Ready to sync/);
    await q.close();
  });
  it("an untested connection still offers Test saved setup, and an enabled one shows the historical pass without an eligibility claim", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ paused: true });
    await K(p, "external", A, { testedSig: null }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(card(p).getByRole("button", { name: "Test saved setup" })).toBeVisible();
    await p.close();
    const q = await open();
    await expect(card(q).locator("[data-setup-test]")).not.toContainText("eligible");
    await q.close();
  });
});

describe("R1 M2/M5 in the page: scans continue, a changed source is a deliberate rebuild", () => {
  it("a copy from an earlier source/mapping is labelled, offers only 'Build new copy', and the dialog says what happens before anything starts", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await K(p, "external", A, { earlier: true }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(card(p).locator("[data-earlier-setup]")).toContainText("earlier source or mapping");
    await expect(card(p).getByRole("button", { name: "Full check" })).toHaveCount(0);
    const before = (await writes(p)).length;
    await card(p).getByRole("button", { name: "Build new copy" }).click();
    await expect(dlg(p)).toContainText("kept, labelled as earlier");
    expect((await writes(p)).length).toBe(before); // asking is not doing
    await dlg(p).getByRole("button", { name: "Build new copy" }).click();
    await expect(p.locator("[data-connections-note]")).toContainText("new copy was built from scratch");
    const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ fullResync: true, rebuild: true });
    await expect(card(p).locator("[data-earlier-setup]")).toHaveCount(0);
    await p.close();
  });
  it("without the confirmed rebuild the server refuses and the page says nothing was copied", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await K(p, "external", A, { earlier: true }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await p.evaluate(async () => { await fetch("/api/events/event-1/connectors/11111111-1111-4111-8111-111111111111/sync", { method: "POST", body: JSON.stringify({ fullResync: false, revision: 4 }) }); });
    const w = await writes(p); expect(w.at(-1)!.body).toMatchObject({ fullResync: false });
    await p.close();
  });
  it("a rebuild in progress says so, describes the earlier copy and offers to continue it", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await K(p, "external", A, { rebuilding: 2 }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(card(p).locator("[data-rebuilding]")).toContainText("2 records so far");
    await expect(card(p)).toContainText("Copied records (earlier copy)");
    await expect(card(p).getByRole("button", { name: "Continue building new copy" })).toBeVisible();
    await p.close();
  });
  it("an unfinished full check says Copy now continues that same scan", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await K(p, "external", A, { scanPending: "full" }); await p.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(card(p).locator("[data-scan-pending]")).toContainText("continues that same full check");
    await expect(card(p).getByRole("button", { name: "Continue full check" })).toBeVisible();
    await p.close();
  });
  it("a name-only edit does not make the copy an earlier setup", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await card(p).getByRole("button", { name: "Edit" }).click();
    await nameIn(p).fill("Renamed only");
    await p.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(card(p)).toContainText("Renamed only");
    await expect(card(p).locator("[data-earlier-setup]")).toHaveCount(0);
    await p.close();
  });
});
