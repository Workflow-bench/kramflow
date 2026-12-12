// @vitest-environment node
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 30_000 });
// R1 F7, mounted: the real entry-point components for effective access, support context, blast radius, handover brief, executive overview, freshness QR, notification summary and the
// archive review, with the real server functions feeding them where they exist, over a disposable transport. Not a database, RLS, realtime or hosted-secret proof.
const SHOTS = process.env.R1_SHOTS_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-insight.tsx"), path.join(__dirname, "insight-fixture.ts"));
  browser = prepared.browser;
  skipReason = prepared.skipReason;
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

type Cfg = Record<string, unknown>;
const SIZES = [[390, 844], [1024, 600], [1200, 750]] as const;
async function open(cfg: Cfg, size: { width: number; height: number } = { width: 1024, height: 700 }): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[r1 insight pageerror]", (e.stack ?? String(e)).slice(0, 700)));
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const seed = {
  live_state: [{ event_id: "11111111-1111-1111-1111-111111111111", active_session_id: "s1", progress_by_session: { s1: { currentOrder: 1 } }, controller_id: null, controller_claimed_at: null }],
  requirements: [{ id: "r1", event_id: "11111111-1111-1111-1111-111111111111", kind: "resource", scope_level: "event", scope_id: null, title: "Wireless mics", quantity: 2, criticality: "critical", department: "Audio", owner_name: "Ana", details: {} }],
  ops_records: [
    { id: "x1", event_id: "11111111-1111-1111-1111-111111111111", kind: "exception", state: "open", version: 1, created_by: "u1", data: { summary: "Fog machine missing" } },
    { id: "x2", event_id: "11111111-1111-1111-1111-111111111111", kind: "incident", state: null, version: 1, created_by: "u1", data: { summary: "Stage left door jammed", severity: "major", at: "2026-11-03T08:00" } },
  ],
};

describe("KF-293 effective access in Settings", () => {
  it("explains your access and everyone's, read-only, with the reason for each ability, and says a pending invite can do nothing yet", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "access" });
    await expect(page.locator("[data-effective-access]")).toContainText("Who can do what");
    const you = page.locator('[data-person="You"]');
    await expect(you).toContainText("Edit the plan");
    await expect(you).toContainText("editor at this event");
    await expect(page.locator('[data-person="pending@example.test"] summary')).toContainText("no access until they accept");
    expect(await page.locator("[data-effective-access] button, [data-effective-access] input, [data-effective-access] select").count()).toBe(0); // explains; grants nothing
    await shot(page, "r1-effective-access-1024x700");
  });
  it("keyboard: each person opens with Enter and Space on the summary, in order; a viewer sees only their own; an error is not 'no access'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "access" });
    await page.locator('[data-person="You"]').waitFor();
    const focused = () => page.evaluate(() => (document.activeElement?.closest("details") as HTMLElement | null)?.dataset.person ?? null);
    const order: (string | null)[] = [];
    for (let i = 0; i < 3; i++) { await page.keyboard.press("Tab"); order.push(await focused()); }
    expect(order).toEqual(["You", "cara@example.test", "pending@example.test"]); // traversal reaches each person in reading order
    await page.locator('[data-person="cara@example.test"] summary').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-person="cara@example.test"]')).toHaveAttribute("open", "");
    await expect(page.locator('[data-person="cara@example.test"]')).toContainText("caller at session s1");
    await page.locator('[data-person="pending@example.test"] summary').focus();
    await page.keyboard.press("Space");
    await expect(page.locator('[data-person="pending@example.test"]')).toHaveAttribute("open", "");
    const v = await open({ view: "access", access: "viewer" });
    await expect(v.locator("[data-effective-access]")).toContainText("Only people who manage members can see everyone");
    const e = await open({ view: "access", access: "error" });
    await expect(e.getByRole("alert")).toContainText("not the same as no access");
  });
  for (const [w, h] of SIZES) it(`no horizontal scroll at ${w}x${h} with 200% text and a long unbroken address`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "access", long: true }, { width: w, height: h });
    await page.locator('[data-person="You"]').waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; document.querySelectorAll("details").forEach((d) => d.setAttribute("open", "")); });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `r1-effective-access-${w}x${h}-200pct`);
  });
});

describe("KF-267 / 356 support summary in Settings", () => {
  // Settings 01 addendum: the default view is readable text; the redacted JSON sits behind a closed disclosure. Labels changed on purpose (Save as file -> Download summary,
  // Copy text -> Copy summary, the JSON block "Support summary" -> "Technical report"); each original assertion is kept in strength below.
  const net = (page: Page) => page.evaluate(() => (window as unknown as { __net: { url: string; method: string }[] }).__net);
  async function openSupport(cfg: Cfg = {}, size?: { width: number; height: number }) {
    const page = await browser!.newPage({ viewport: size ?? { width: 1024, height: 700 } });
    page.on("pageerror", (e) => console.warn("[support pageerror]", (e.stack ?? String(e)).slice(0, 500)));
    await page.addInitScript(() => {
      const w = window as unknown as { __net: { url: string; method: string }[] };
      w.__net = [];
      const f = window.fetch;
      window.fetch = ((i: RequestInfo | URL, init?: RequestInit) => { w.__net.push({ url: String(i), method: init?.method ?? "GET" }); return f(i, init); }) as typeof fetch;
      const o = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, m: string, u: string | URL, ...r: unknown[]) { w.__net.push({ url: String(u), method: m }); return (o as (...a: unknown[]) => void).call(this, m, u, ...r); } as typeof XMLHttpRequest.prototype.open;
      navigator.sendBeacon = ((u: string | URL) => { w.__net.push({ url: String(u), method: "BEACON" }); return true; }) as typeof navigator.sendBeacon;
    });
    await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ view: "support", ...cfg }))}`);
    return page;
  }
  const sent = async (page: Page, from: number) => (await net(page)).slice(from).filter((r) => r.method !== "GET" || !/display-engine\/time/.test(r.url));
  const group = (page: Page) => page.getByRole("group", { name: "Support summary" });

  it("previews a readable summary first (no raw JSON), copies and downloads readable text, downloads the JSON separately, and sends nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await expect(page.getByRole("heading", { name: "Support summary" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Download summary" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Copy summary" })).toBeDisabled();
    await expect(page.locator("#why-support")).toContainText("preview the summary first");
    await page.getByRole("button", { name: "Preview summary" }).click();
    const g = group(page);
    await expect(g).toContainText("snapshot");
    await expect(g).toContainText("Reference");
    await expect(g).toContainText("Captured at");
    await expect(g).toContainText("Connection to the show");
    await expect(g).toContainText("Internet status reported by this browser");
    await expect(g).toContainText("Clock synchronization");
    await expect(g).toContainText("App version");
    await expect(g.locator("[data-support-row='App version']")).toHaveText("Not available");
    await expect(g.locator("[data-support-row='Recent actions']")).toHaveText("No actions recorded in this tab");
    await expect(g).toContainText("does not prove that the app server or the live show is current");
    const visible = await page.locator("[data-support-context]").innerText();
    expect(visible).not.toMatch(/"redacted"|"client"|"userAgent"|\{|\}/);
    await expect(page.locator("[data-support-context]")).toContainText("nothing is sent from here");
    await expect(page.locator("pre")).toBeHidden(); // the JSON is inside the closed disclosure
    const before = (await net(page)).length;
    const h0 = await page.evaluate(() => (window as unknown as { __h: { log(): unknown[] } }).__h.log().length);

    // readable text download
    const dl = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download summary" }).click();
    const d = await dl;
    expect(d.suggestedFilename()).toMatch(/^kramflow-support-summary-KF-[A-Z0-9-]+\.txt$/);
    const textBody = (await readFile((await d.path())!, "utf8"));
    expect(textBody).toContain("Kramflow support summary");
    expect(textBody).toContain("Clock synchronization:");
    expect(textBody).not.toMatch(/[{}]|"redacted"/);
    await expect(page.getByRole("status")).toContainText("Nothing was sent anywhere");

    // technical JSON download: separate, explicit, parses, keeps the schema and redaction
    await page.getByText("Technical details (for support)").click();
    const dj = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download technical report (.json)" }).click();
    const j = await dj;
    expect(j.suggestedFilename()).toMatch(/^kramflow-support-KF-[A-Z0-9-]+\.json$/);
    const parsed = JSON.parse(await readFile((await j.path())!, "utf8"));
    expect(Object.keys(parsed).sort()).toEqual(["client", "clock", "connection", "generatedAt", "notIncluded", "recent", "redacted", "reference", "steps", "version"]);
    expect(parsed.redacted).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain("@");
    // one bundle: the text file's reference and capture instant are the JSON's
    expect(textBody).toContain(`Reference: ${parsed.reference}`);
    expect(Object.keys(parsed.client).sort()).toEqual(["build", "online", "userAgent", "viewport"]);

    expect(await sent(page, before)).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __h: { log(): unknown[] } }).__h.log().length)).toBe(h0);
    await shot(page, "support-summary-1024x700");
  });

  it("the technical disclosure is closed by default, opens and closes by keyboard, and shows the same redacted bundle", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.getByRole("button", { name: "Preview summary" }).click();
    const summary = page.getByText("Technical details (for support)");
    expect(await page.locator("[data-support-technical]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    await summary.focus();
    await page.keyboard.press("Enter");
    expect(await page.locator("[data-support-technical]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    const pre = page.getByLabel("Technical report");
    await expect(pre).toContainText('"redacted": true');
    await expect(pre).not.toContainText("@");
    const ref = await page.locator("[data-support-row='Reference']").innerText();
    await expect(pre).toContainText(`"reference": "${ref}"`); // the same snapshot as the readable view
    await page.keyboard.press("Tab");
    await expect(pre).toBeFocused();
    await summary.focus();
    await page.keyboard.press("Space");
    expect(await page.locator("[data-support-technical]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
  });

  it("copy puts readable text (not JSON) on the clipboard; a failed copy shows the text to copy by hand; Refresh clears the old success note", async (ctx) => {
    if (SKIP(ctx)) return;
    const ctxB = await browser!.newContext({ viewport: { width: 1024, height: 700 } });
    await ctxB.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
    const page = await ctxB.newPage();
    await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ view: "support" }))}`);
    await page.getByRole("button", { name: "Preview summary" }).click();
    await page.getByRole("button", { name: "Copy summary" }).click();
    await expect(page.getByRole("status")).toContainText("Summary copied");
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    if (clip !== null) { expect(clip).toContain("Kramflow support summary"); expect(clip).toContain("Reference: KF-"); expect(clip).not.toMatch(/[{}]|"redacted"/); }
    await page.getByRole("button", { name: "Refresh summary" }).click();
    await expect(page.getByRole("status")).toHaveCount(0); // a stale "copied" note does not survive a new snapshot
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) }, configurable: true }); });
    await page.getByRole("button", { name: "Copy summary" }).click();
    await expect(page.getByRole("status")).toContainText("by hand");
    const manual = page.getByLabel("Summary text to copy by hand");
    await expect(manual).toBeVisible();
    expect(await manual.inputValue()).toContain("Kramflow support summary");
    await ctxB.close();
  });

  it("a failed download says so and offers the text to copy by hand", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.getByRole("button", { name: "Preview summary" }).click();
    await page.evaluate(() => { URL.createObjectURL = () => { throw new Error("no blobs"); }; });
    await page.getByRole("button", { name: "Download summary" }).click();
    await expect(page.getByRole("status")).toContainText("Couldn't save the file");
    await expect(page.getByLabel("Summary text to copy by hand")).toBeVisible();
  });

  it("shows recent actions in words (counts and the latest), with long values wrapped, never 'no errors'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.evaluate(() => {
      const r = (window as unknown as { __record: (e: { key: string; outcome: string; code?: string }) => void }).__record;
      r({ key: "session:11111111-1111-1111-1111-111111111111:archive", outcome: "confirmed" });
      r({ key: "cue:abcdefghijklmnopqrstuvwxyz0123456789:cancel", outcome: "rejected", code: "stale_version" });
      r({ key: "x".repeat(80), outcome: "unknown" });
    });
    await page.getByRole("button", { name: "Preview summary" }).click();
    const row = page.locator("[data-support-row='Recent actions']");
    await expect(row).toContainText("3 recorded in this tab (1 confirmed, 1 refused by the server, 1 outcome not known)");
    await expect(row).toContainText("session.id.archive: confirmed");
    await expect(group(page)).not.toContainText("stale_version"); // internal codes stay in the technical report
    await expect(group(page)).not.toContainText(/no errors/i);
    await page.getByText("Technical details (for support)").click();
    await expect(page.getByLabel("Technical report")).toContainText("stale_version");
  });

  it("offline: the browser's own report is shown as that, and the readable view still never claims the show is current", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Preview summary" }).click();
    await expect(page.locator("[data-support-row='Internet status reported by this browser']")).toHaveText("This browser reports it is offline");
    await expect(page.locator("[data-support-row='Connection to the show']")).toHaveText("Connected when captured"); // the entry mounts connection="connected": two different facts, shown separately
    await page.context().setOffline(false);
  });

  it("a refresh takes a new snapshot of the same panel and keeps the text and JSON in step", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.getByRole("button", { name: "Preview summary" }).click();
    const r1 = await page.locator("[data-support-row='Reference']").innerText();
    await page.waitForTimeout(40);
    await page.getByRole("button", { name: "Refresh summary" }).click();
    const r2 = await page.locator("[data-support-row='Reference']").innerText();
    expect(r2).not.toBe(r1);
    await page.getByText("Technical details (for support)").click();
    await expect(page.getByLabel("Technical report")).toContainText(`"reference": "${r2}"`);
    await expect(page.getByLabel("Technical report")).not.toContainText(r1);
  });

  it("keyboard: Preview, Download, Copy, then the technical disclosure are reachable in order", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport();
    await page.keyboard.press("Tab"); // the Support summary disclosure itself is now the first stop (it is a disclosure in Settings)
    await expect(page.locator("[data-support-context] > summary")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Preview summary" })).toBeFocused();
    await page.keyboard.press("Enter"); // Preview summary
    await expect(group(page)).toBeVisible();
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    await expect(page.getByText("Technical details (for support)")).toBeFocused();
  });

  for (const [w, h] of [[320, 700], [390, 844], [1024, 600], [1280, 750]] as const) for (const zoom of ["100%", "200%"]) it(`no horizontal scroll at ${w}x${h}, ${zoom} text, with the disclosure open and long action values`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openSupport({}, { width: w, height: h });
    await page.evaluate(() => { (window as unknown as { __record: (e: { key: string; outcome: string }) => void }).__record({ key: "x".repeat(80), outcome: "unknown" }); });
    await page.getByRole("button", { name: "Preview summary" }).click();
    await page.getByText("Technical details (for support)").click();
    await page.evaluate((z) => { document.documentElement.style.fontSize = z; }, zoom);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    const fs = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("[data-support-row='Reference']")!).fontSize));
    expect(fs).toBeGreaterThanOrEqual(zoom === "200%" ? 24 : 12);
    if ((w === 320 || w === 1280) && zoom === "100%") await shot(page, `support-summary-${w}x${h}`);
  });
});

describe("KF-364 blast radius in the notification preview", () => {
  const preview = async (cfg: Cfg, size?: { width: number; height: number }) => {
    const page = await open({ view: "notify", ...cfg }, size);
    await page.getByLabel("Subject").fill("Opening moved");
    await page.getByRole("button", { name: "See who is affected" }).click();
    await page.locator("[data-blast-radius]").waitFor();
    return page;
  };
  it("lists timing, people, equipment, media, screens and acknowledgements from real authorized dependencies, and says where coverage ends", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await preview({});
    const b = page.locator("[data-blast-radius]");
    await expect(b).toContainText("later cue");
    await expect(b).toContainText("Ana Audio");
    await expect(b).toContainText("Wireless mics");
    await expect(b).toContainText("Backdrop video");
    await expect(b).toContainText("Every screen showing these shows updates");
    await expect(b).toContainText("not known here");
    await expect(b).toContainText("Only requirements that were recorded are linked");
    expect(await page.getByRole("button", { name: /^Send/ }).count()).toBeGreaterThan(0); // the preview did not send anything
    expect((await page.evaluate(() => (window as unknown as { __h: { log(): { method: string; url: string }[] } }).__h.log())).filter((c) => c.url.includes("/notifications")).length).toBe(1);
    await shot(page, "r1-blast-radius-1024x700");
  });
  for (const [w, h] of SIZES) it(`no horizontal scroll at ${w}x${h} with 200% text and a long unbroken requirement name`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await preview({ long: true }, { width: w, height: h });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `r1-blast-radius-${w}x${h}-200pct`);
  });
});

describe("KF-365 handover brief and KF-412 executive overview", () => {
  it("shows the live position, what is not ready, open issues and what could not be read; it never takes control", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "brief", seed });
    await page.locator("[data-handover]").waitFor();
    const h = page.locator("[data-handover]");
    await expect(h).toContainText("Opening");
    await expect(h).toContainText("Keynote");
    await expect(h).toContainText("Wireless mics");
    await expect(h).toContainText("Fog machine missing");
    await expect(page.locator('[data-takes-control="false"]')).toBeVisible();
    expect(await page.getByRole("button", { name: /take|control|claim/i }).count()).toBe(0);
    await expect(page.locator("[data-unavailable]")).toContainText("not yet confirmed");
    const ex = page.locator("[data-executive]");
    await expect(ex).toContainText("Stage left door jammed");
    await expect(ex).toContainText("No finance system is linked");
    await shot(page, "r1-brief-1024x700");
  });
  it("without the permission to issue versions there is no executive overview, and it says why; unreadable sources are listed, not shown as none", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "brief", canIssue: false, seed: { live_state: [] } });
    await page.locator("[data-handover]").waitFor();
    await expect(page.locator("[data-executive]")).toContainText("issue plan versions");
    await expect(page.locator("[data-unavailable]")).toContainText("live show is right now couldn't be read");
  });
  it("keyboard: Refresh is first in the tab order and re-reads", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "brief", seed });
    await page.locator("[data-handover]").waitFor();
    const reads = async () => (await page.evaluate(() => (window as unknown as { __h: { log(): { url: string }[] } }).__h.log())).filter((c) => c.url.endsWith("/insight")).length;
    const before = await reads();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Refresh" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(reads).toBe(before + 1);
  });
  for (const [w, h] of SIZES) it(`no horizontal scroll at ${w}x${h} with 200% text and a long unbroken cue name`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "brief", seed, long: true }, { width: w, height: h });
    await page.locator("[data-handover]").waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `r1-brief-${w}x${h}-200pct`);
  });
});

describe("KF-367 freshness QR on a printed page", () => {
  it("ready: a real code that names the issued version; disabled / nothing issued / unavailable each say what is true and print no code", async (ctx) => {
    if (SKIP(ctx)) return;
    const ready = await open({ view: "qr" });
    const aside = ready.locator("[data-freshness]");
    await expect(aside).toHaveAttribute("data-freshness", "ready");
    await expect(aside).toContainText("version 3");
    await expect(aside).toContainText("Scanning needs a connection");
    expect(await aside.locator("img").getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    await shot(ready, "r1-freshness-qr-ready");
    for (const [state, text] of [["disabled", "isn't set up on this deployment"], ["no_issue", "No version has been issued yet"], ["unavailable", "Couldn't make a code"]] as const) {
      const p = await open({ view: "qr", qr: state });
      await expect(p.locator("[data-freshness]")).toContainText(text);
      expect(await p.locator("[data-freshness] img").count()).toBe(0);
    }
  });
  for (const [w, h] of SIZES) it(`fits ${w}x${h} at 200% text`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "qr" }, { width: w, height: h });
    await page.locator('[data-freshness="ready"]').waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
  });
});

describe("KF-366 notice summary and KF-414 archive review", () => {
  const notice = (id: string, title: string, priority: string, at: string) => ({ id, event_id: "11111111-1111-1111-1111-111111111111", kind: "notification", state: "delivered", version: 1, created_by: "u1", created_at: at, updated_at: at, data: { userId: "u1", label: "Me", title, priority, cueIds: ["c1"] } });
  it("repeated low-priority notices are grouped and counted, urgent ones are never merged, and nothing is hidden from the list", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "records", kind: "notification", seed: { ops_records: [notice("n1", "Rehearsal moved", "low", "2026-11-03T08:00:00Z"), notice("n2", "Rehearsal moved", "low", "2026-11-03T08:05:00Z"), notice("n3", "Door code changed", "urgent", "2026-11-03T08:06:00Z"), notice("n4", "Door code changed", "urgent", "2026-11-03T08:07:00Z")] } });
    const d = page.locator("[data-notice-digest]");
    await d.waitFor();
    await expect(d).toContainText("Urgent (2)");
    await expect(d).toContainText("Rehearsal moved ×2");
    await expect(d).toContainText("Nothing is deleted: all 4 are in the list below");
    expect(await page.locator("li[data-record]").count()).toBe(4);
    await shot(page, "r1-notice-summary-1024x700");
  });
  it("the archive dialog lists what is open, warns without blocking, and says what it cannot know; an unreadable check is not 'nothing open'", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ view: "archive", seed });
    const r = page.locator("[data-archive-review]");
    await expect(r).toContainText("2 things still open");
    await expect(r).toContainText("Fog machine missing");
    await expect(r).toContainText("Stage left door jammed");
    await expect(r).toContainText("Archiving goes ahead either way");
    await expect(r).toContainText("aren't recorded in KramFlow");
    await page.getByLabel("Reason (kept in the history)").fill("Event finished");
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toBeEnabled(); // not blocked
    const bad = await open({ view: "archive", recordsFail: true });
    await expect(bad.locator("[data-archive-review]")).toContainText("not the same as nothing open");
    await shot(page, "r1-archive-review-1024x700");
  });
  for (const [w, h] of SIZES) it(`archive review fits ${w}x${h} at 200% text with a long unbroken exception`, async (ctx) => {
    if (SKIP(ctx)) return;
    const long = { ...seed, ops_records: [{ ...seed.ops_records[0], data: { summary: "E".repeat(150) } }] };
    const page = await open({ view: "archive", seed: long }, { width: w, height: h });
    await page.locator("[data-archive-review] ul").waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await overflow(page)).toBeLessThanOrEqual(1);
  });
});
