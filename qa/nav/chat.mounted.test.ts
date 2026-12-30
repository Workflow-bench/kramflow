// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__chat, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { sampleText, technicalText } from "@/lib/integrations/chat-preview";
import { REVOKE_ONE_REASON, UNAVAILABLE_NOTES } from "@/lib/auth/account-sessions";
import { buildChatPreview } from "@/lib/integrations/chat-preview-build";
import { cleanMessage, dedupeKey, slackFrom, teamsFrom } from "@/lib/integrations/notifier";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 90_000 });
// Settings 09: Chat updates through the REAL Settings page, section switcher, workspace hook and panel. Only the outside world (the preview answer with every failure, and the clipboard) is scripted in qa/nav/chat-fixture.ts. CONTROLLED-transport
// proof of page behaviour: NOT the real route, authentication or database (route tests, the isolated-stack run and the real-HTTP/browser script cover those). Nothing is sent: a recorder asserts there is no write, beacon or provider request.
// This file also holds the NEW-SHAPE POSITIVE TWINS of the seven original Codex browser probes (codex-audit/probes.test.ts). Those probes script the OLD answer shape, which the strict contract now refuses before their original assertion,
// so after the correction they fail for shape reasons; each twin below keeps that probe's intent against the current shape (mapping in the handoff).
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "chat-fixture.ts")); ({ browser, skipReason } = prepared); }, 560_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const APP = "https://app.invalid";
const X = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__chat[f](...args), [fn, a] as [string, any[]]);
/** A valid answer built by the REAL server builder; `subject`/`summary` re-derive the first example's payloads through the real formatter so the answer stays internally consistent. */
function body(over: { subject?: string; summary?: string } = {}): any {
  const j: any = JSON.parse(JSON.stringify(buildChatPreview("event-1", APP, Date.UTC(2026, 10, 24, 12))));
  if (over.subject || over.summary) {
    const b = j.bundles[0];
    const m = { kind: b.kind, eventId: j.eventId, subject: over.subject ?? b.subject, summary: over.summary ?? b.summary, recordPath: new URL(b.link).pathname, version: 3, audience: "team" as const };
    const c = cleanMessage(m, APP);
    Object.assign(b, { subject: c.subject, summary: c.summary, slack: slackFrom(c), teams: teamsFrom(c), dedupeKey: dedupeKey("slack", "local-example", m) });
  }
  return j;
}
const A = () => body({ subject: "PRIVATE EVENT-A PREVIEW" }), B = () => body({ subject: "PRIVATE EVENT-B PREVIEW" });
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, opts: { settle?: boolean; ctx?: Record<string, unknown>; section?: string } = {}): Promise<Page> {
  const ctx = await browser!.newContext({ viewport: size, ...(opts.ctx ?? {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10_000);
  p.on("pageerror", (e) => console.warn("[chat pageerror]", String(e).slice(0, 300)));
  await p.addInitScript(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, ms === 15000 ? 300 : ms, ...a); }); // harness only: the 15 s read deadline becomes 0.3 s
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", body: body(), ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, opts.section ?? "Chat updates");
  if (opts.settle !== false) await p.locator("[data-updates]:not([data-load='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const close = async (p: Page) => { await p.context().close(); };
const root = (p: Page) => p.locator("[data-updates]").first();
const paints = (p: Page, n = 3) => p.evaluate((k) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const noWrites = async (p: Page) => { expect(await X(p, "forbidden")).toEqual([]); expect(await X(p, "beacons")).toEqual([]); expect((await X(p, "calls")).filter((c: any) => c.method !== "GET")).toEqual([]); };
const reads = (p: Page) => X(p, "count") as Promise<number>;
const copyBtn = (p: Page) => p.getByRole("button", { name: "Copy sample text" });
const announce = (p: Page) => p.locator("[data-chat-announce]");

describe("U01 strict bounded reads and ownership (twins of the original probes + new)", () => {
  it("twin of 'ok:true with missing preview crashes': a body that is only {ok:true} is a recoverable error, not a page crash", async (ctx) => {
    SKIP(ctx);
    const p = await open({ dflt: { mode: "hold" } }, undefined, { settle: false });
    const errors: string[] = []; p.on("pageerror", (e) => errors.push(e.message));
    await p.waitForFunction(() => (window as any).__chat.held() > 0);
    await X(p, "releaseAll", { mode: "ok", body: { ok: true } });
    await expect(p.locator("[data-chat-error='invalid']")).toBeVisible();
    await expect(p.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    await close(p);
  });
  it("refuses a body that is missing a part, for another event, not marked as a sample, or with the wrong schema; never defaults to empty, OFF or not-sent", async (ctx) => {
    SKIP(ctx);
    const bad: [string, (j: any) => void][] = [["no bundles", (j) => delete j.bundles], ["other event", (j) => { j.eventId = "event-2"; }], ["not a sample", (j) => { j.sample = false; }], ["wrong schema", (j) => { j.schema = "x"; }], ["no delivery flags", (j) => delete j.delivery], ["bad time", (j) => { j.capturedAt = "soon"; }], ["external link", (j) => { j.bundles[0].link = "https://outside.invalid/e/event-1/operator/cue-sheet"; }]];
    for (const [name, f] of bad) {
      const j = body(); f(j);
      const p = await open({ body: j });
      await expect(p.locator("[data-chat-error='invalid']"), name).toBeVisible();
      await expect(p.locator("[data-sender-off], [data-chat-card], [data-chat-states]"), name).toHaveCount(0);
      await expect(p.locator("[data-updates]")).not.toContainText("OFF");
      await close(p);
    }
  });
  it("twin of 'sender and email claimed but still OFF': a contradictory answer is unexpected and never says OFF or that email isn't built", async (ctx) => {
    SKIP(ctx);
    for (const flag of ["senderConnected", "emailSupported"]) {
      const j = body(); j.delivery[flag] = true;
      const p = await open({ body: j });
      await expect(p.locator("[data-chat-error='unexpected']")).toBeVisible();
      await expect(p.locator("[data-updates]")).not.toContainText("OFF");
      await expect(p.locator("[data-updates]")).not.toContainText("isn't built");
      await expect(p.locator("[data-updates]")).not.toContainText("Preview only");
      await close(p);
    }
  });
  it("twin of 'account switching retains the previous preview': A -> B -> A starts clean each time, with a new read, and a late old reply stays silent", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: A() });
    await expect(p.locator("[data-chat-subject]")).toContainText("PRIVATE EVENT-A PREVIEW");
    const n = await reads(p);
    await X(p, "setDefault", { mode: "hold" });
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await paints(p);
    await expect(root(p)).not.toContainText("PRIVATE EVENT-A");
    await expect(p.locator("[data-updates][data-load='loading']")).toBeVisible();
    expect(await reads(p)).toBe(n + 1);
    await p.evaluate(() => (window as any).__setUser("user-aaaa"));
    await paints(p);
    expect(await reads(p)).toBe(n + 2);
    await X(p, "release", 0, { mode: "ok", body: B() }); // the B reply arrives late, after A is current again
    await paints(p, 5);
    await expect(root(p)).not.toContainText("PRIVATE EVENT-B");
    await expect(root(p)).not.toContainText("PRIVATE EVENT-A");
    await X(p, "release", 0, { mode: "ok", body: A() });
    await expect(p.locator("[data-chat-subject]")).toContainText("PRIVATE EVENT-A PREVIEW");
    await close(p);
  });
  it("signing out clears the preview and every notice, and starts no read", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: A() });
    await copyBtn(p).click();
    await expect(announce(p)).toContainText("copied");
    const n = await reads(p);
    await p.evaluate(() => (window as any).__setUser(null));
    await paints(p);
    await expect(root(p)).not.toContainText("PRIVATE EVENT-A");
    await expect(announce(p)).not.toContainText("copied");
    expect(await reads(p)).toBe(n);
    await close(p);
  });
  it("twin of 'abort-ignoring transport leaves Loading': a reply that never arrives, and a body that never ends, both end as an error with Try again", async (ctx) => {
    SKIP(ctx);
    for (const mode of ["hang", "slowbody"]) {
      const p = await open({ dflt: { mode } }, undefined, { settle: false });
      await expect(p.locator("[data-chat-error='unavailable']")).toBeVisible();
      await expect(p.getByText("Loading…", { exact: true })).toHaveCount(0);
      await X(p, "setDefault", { mode: "ok", body: body() });
      await p.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(p.locator("[data-chat-card]")).toBeVisible();
      await close(p);
    }
  });
  it("twin of 'a failed first read has no recovery': 503 gives a read-only Try again that sends nothing and recovers", async (ctx) => {
    SKIP(ctx);
    const p = await open({ dflt: { mode: "status", status: 503, body: { ok: false } } });
    await expect(p.locator("[data-chat-error='unavailable']")).toContainText("doesn't mean anything was sent");
    await X(p, "setDefault", { mode: "ok", body: body() });
    await p.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(p.locator("[data-chat-card]")).toBeVisible();
    await noWrites(p);
    await close(p);
  });
  it("never overlaps reads: repeated Refresh while one is pending makes one request, and a late answer after recovery is not applied twice", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    const n = await reads(p);
    await X(p, "setDefault", { mode: "hold" });
    const r = p.getByRole("button", { name: "Refresh preview" });
    await r.click(); await r.click({ force: true, noWaitAfter: true }).catch(() => {});
    await paints(p);
    expect(await reads(p)).toBe(n + 1);
    await X(p, "release", 0, { mode: "ok", body: body() });
    await expect(p.locator("[data-chat-refresh]")).toBeEnabled();
    expect(await reads(p)).toBe(n + 1);
    await close(p);
  });
  it("a definite 401, 403 or 404 on refresh clears the private preview and notices; a transient error keeps the SAME context's last good preview, visibly stale, until recovery", async (ctx) => {
    SKIP(ctx);
    for (const [status, kind] of [[401, "denied"], [403, "denied"], [404, "missing"]] as const) {
      const p = await open({ body: A() });
      await copyBtn(p).click();
      await X(p, "setDefault", { mode: "status", status, body: { ok: false } });
      await p.getByRole("button", { name: "Refresh preview" }).click();
      await expect(p.locator(`[data-chat-error='${kind}']`)).toBeVisible();
      await expect(root(p)).not.toContainText("PRIVATE EVENT-A");
      await expect(p.locator("[data-chat-card], [data-chat-states], [data-chat-tabs]")).toHaveCount(0);
      await expect(announce(p)).not.toContainText("copied");
      await close(p);
    }
    const p = await open({ body: A() });
    const captured = await p.locator("[data-chat-captured]").textContent();
    await X(p, "setDefault", { mode: "status", status: 503, body: { ok: false } });
    await p.getByRole("button", { name: "Refresh preview" }).click();
    await expect(p.locator("[data-chat-stale]")).toContainText("captured at");
    await expect(p.locator("[data-chat-subject]")).toContainText("PRIVATE EVENT-A PREVIEW");
    expect(await p.locator("[data-chat-captured]").textContent()).toBe(captured);
    await X(p, "setDefault", { mode: "ok", body: A() });
    await p.locator("[data-chat-stale]").getByRole("button", { name: "Try again" }).click();
    await expect(p.locator("[data-chat-stale]")).toHaveCount(0);
    await close(p);
  });
});

describe("U02/U03/U05 readable examples, real destinations, one sanitized bundle", () => {
  it("shows a readable Slack AND Teams example by default, JSON only inside a closed Technical details, with the invented text, masked contact and kept '&'", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-chat-card='slack'] [data-chat-subject]")).toContainText("Example: plan issued");
    await expect(p.locator("[data-chat-summary]")).toContainText("[email hidden]");
    await expect(p.locator("[data-chat-summary]")).not.toContainText("sm@example.com");
    await expect(p.locator("[data-chat-tech]")).not.toHaveAttribute("open", "");
    await expect(p.locator("[data-chat-card]")).not.toContainText("{");
    await p.getByRole("tab", { name: "Microsoft Teams" }).click();
    await expect(p.locator("[data-chat-card='teams'] [data-chat-subject]")).toContainText("Example: plan issued");
    await expect(p.locator("[data-chat-card='teams']")).not.toContainText("attachments");
    await p.getByRole("radio", { name: "Call changed" }).click();
    await expect(p.locator("[data-chat-subject]")).toHaveText("Example: Q&A call changed");
    await close(p);
  });
  it("links to THIS event's real destination for each kind, labelled as the real event, never /plan", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    const link = p.locator("[data-chat-link]");
    expect(await link.getAttribute("href")).toBe(`${APP}/e/event-1/operator/cue-sheet`);
    await expect(link).toHaveText("Open Plan for this event");
    await expect(root(p)).toContainText("opens the real event, not a practice copy");
    await p.getByRole("radio", { name: "Requirement flagged" }).click();
    expect(await link.getAttribute("href")).toBe(`${APP}/e/event-1/readiness`);
    await expect(link).toHaveText("Open Readiness for this event");
    for (const a of await p.locator("[data-updates] a").all()) expect(await a.getAttribute("href")).not.toMatch(/\/plan(\/|$|\?)/);
    await close(p);
  });
  it("shows the event as context, labelled apart from the invented example, with the preview capture time", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-chat-context]")).toContainText("This event: Spring Gala");
    await expect(p.locator("[data-chat-context]")).toContainText("example text below is invented");
    await expect(p.locator("[data-chat-captured]")).toContainText("Preview captured");
    await expect(p.locator("[data-chat-card]")).not.toContainText("Spring Gala");
    await close(p);
  });
  it("keeps the chosen example and channel across section browsing without a new read, and resets them for another account", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await p.getByRole("tab", { name: "Microsoft Teams" }).click();
    await p.getByRole("radio", { name: "Requirement flagged" }).click();
    const n = await reads(p);
    await goTo(p, "Navigation"); await goTo(p, "Chat updates");
    await expect(p.getByRole("tab", { name: "Microsoft Teams" })).toHaveAttribute("aria-selected", "true");
    await expect(p.locator("[data-chat-subject]")).toHaveText("Example: requirement flagged");
    expect(await reads(p)).toBe(n);
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.locator("[data-updates]:not([data-load='loading'])")).toBeVisible();
    await expect(p.getByRole("tab", { name: "Slack" })).toHaveAttribute("aria-selected", "true");
    await expect(p.locator("[data-chat-subject]")).toHaveText("Example: plan issued");
    await close(p);
  });
  it("copies the captured snapshot of the exact channel with an awaited outcome, and offers the text by hand when the clipboard refuses or is missing", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    const shown = `${await p.locator("[data-chat-subject]").textContent()}\n${await p.locator("[data-chat-summary]").textContent()}\n${await p.locator("[data-chat-link]").textContent()}: ${await p.locator("[data-chat-link]").getAttribute("href")}`;
    await copyBtn(p).click();
    await expect(announce(p)).toContainText("Sample text copied. Nothing was sent.");
    expect((await X(p, "written"))[0]).toBe(shown);
    await p.getByRole("tab", { name: "Microsoft Teams" }).click();
    await p.getByRole("button", { name: "Copy technical payload" }).click();
    await expect(announce(p)).toContainText("Technical payload copied");
    const tech = JSON.parse((await X(p, "written"))[1]);
    expect(tech.channel).toBe("teams"); expect(tech.payload.type).toBe("message"); expect(JSON.stringify(tech)).not.toContain("sm@example.com");
    for (const mode of ["deny", "missing"]) {
      await X(p, "clipMode", mode);
      await copyBtn(p).click();
      await expect(p.locator("[data-chat-copy-fallback] textarea")).toHaveValue(shown);
      await expect(announce(p)).toContainText("Copy didn't work");
    }
    await noWrites(p);
    await close(p);
  });
  it("a clipboard answer that arrives after the account changed never updates the newer view", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: A() });
    await X(p, "clipMode", "hold");
    await copyBtn(p).click();
    await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await X(p, "setDefault", { mode: "ok", body: B() });
    await p.evaluate(() => (window as any).__setUser("user-aaaa")); await p.evaluate(() => (window as any).__setUser("user-bbbb"));
    await expect(p.locator("[data-chat-subject]")).toContainText("PRIVATE EVENT-B PREVIEW");
    await X(p, "clipRelease");
    await paints(p, 5);
    await expect(announce(p)).not.toContainText("copied");
    await expect(p.locator("[data-chat-copy-fallback]")).toHaveCount(0);
    await close(p);
  });
  it("sanitizes the whole message: a subject with an email, phone, link or mention is masked in view, copy and technical payload alike", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: body({ subject: "Call lead@example.com or +1 555 010 0199 @channel https://outside.invalid/x" }) });
    await expect(p.locator("[data-chat-subject]")).not.toContainText("lead@example.com");
    await expect(p.locator("[data-chat-subject]")).toContainText("[email hidden]");
    await copyBtn(p).click();
    await p.getByRole("button", { name: "Copy technical payload" }).click();
    for (const t of await X(p, "written")) for (const bad of ["lead@example.com", "555 010", "@channel", "outside.invalid"]) expect(t).not.toContain(bad);
    await close(p);
  });
});

describe("U04/U05 honest states, no pretend setup, nothing sent", () => {
  it("twin of the sample control: says preview only and no sender connected; email is a separate, unsupported matter; no delivery promise anywhere", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-sender-off]")).toContainText("Preview only — no sender connected.");
    await expect(p.locator("[data-sender-off]")).toContainText("Preview only.");
    await expect(p.locator("[data-chat-availability]")).toContainText("Email: not supported");
    await expect(p.locator("[data-chat-availability]")).toContainText("in-app notifications, quiet hours and live control");
    const t = (await root(p).innerText()).toLowerCase();
    for (const bad of ["sent once", "will be tried again", "will not be tried again", "exactly once", "delivered", "queued:"]) expect(t, bad).not.toContain(bad);
    await expect(p.locator("[data-chat-states]")).toContainText("examples only");
    await expect(p.locator("[data-chat-states]")).toContainText("does not mean anyone saw, read or acted");
    await expect(p.locator("[data-chat-states]")).toContainText("could duplicate it");
    await close(p);
  });
  it("offers no setup that cannot work: no address or secret field, and no Send, Save, Enable or Test control", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await expect(p.locator("[data-updates] input, [data-updates] select")).toHaveCount(0);
    await expect(p.locator("[data-updates] textarea")).toHaveCount(0);
    for (const b of await p.locator("[data-updates] button").all()) expect((await b.innerText()).trim()).not.toMatch(/\b(send|save|enable|turn on|test|connect)\b/i);
    await p.locator("[data-chat-before] summary").click();
    await expect(p.locator("[data-chat-before]")).toContainText("Proposed:");
    await expect(p.locator("[data-chat-before]")).toContainText("Nothing below is asked for or stored here");
    await close(p);
  });
  it("load, section switch, tab and example changes, disclosures, refresh and copy send no write, beacon or provider request", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await p.getByRole("tab", { name: "Microsoft Teams" }).click();
    await p.locator("[data-chat-tech] summary").click();
    await p.locator("[data-chat-before] summary").click();
    await p.getByRole("button", { name: "Refresh preview" }).click();
    await copyBtn(p).click();
    await goTo(p, "Navigation"); await goTo(p, "Chat updates");
    await noWrites(p);
    const urls = (await X(p, "calls")).map((c: any) => c.url.split("?")[0]).filter((u: string) => u.includes("updates"));
    expect(urls.every((u: string) => u === "/api/events/event-1/updates")).toBe(true);
    await close(p);
  });
  it("is keyboard-operable: arrow keys move between channels, focus stays on Refresh after a refresh, and the status region is polite and persistent", async (ctx) => {
    SKIP(ctx);
    const p = await open();
    await p.getByRole("tab", { name: "Slack" }).focus();
    await p.keyboard.press("ArrowRight");
    await expect(p.getByRole("tab", { name: "Microsoft Teams" })).toBeFocused();
    await expect(p.getByRole("tab", { name: "Microsoft Teams" })).toHaveAttribute("aria-selected", "true");
    await p.keyboard.press("Home");
    await expect(p.getByRole("tab", { name: "Slack" })).toBeFocused();
    const r = p.getByRole("button", { name: "Refresh preview" });
    await r.focus(); await p.keyboard.press("Enter");
    await expect(r).toBeEnabled();
    await expect(r).toBeFocused();
    expect(await announce(p).getAttribute("aria-live")).toBe("polite");
    expect(await announce(p).getAttribute("role")).toBe("status");
    await close(p);
  });
  it("leaves its neighbour alone: Signed-in devices opens its own account panel (Settings 10) and nothing of Chat updates appears there", async (ctx) => {
    SKIP(ctx);
    const sessions = { ok: true, schema: "account-sessions", version: 1, accountId: "user-aaaa", capturedAt: "2026-11-25T12:00:00Z", directory: { available: false, reason: "not_installed", note: UNAVAILABLE_NOTES.not_installed }, capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: false, reason: REVOKE_ONE_REASON } } };
    const p = await open({ sessions }, undefined, { settle: false, section: "Signed-in devices" });
    await expect(p.locator("[data-sessions-unavailable]")).toContainText("isn't available");
    await expect(p.locator("[data-updates]")).toHaveCount(0);
    await close(p);
  });

});

describe("U05 geometry: 320x700, 390x844, 1024x600, 1200x750 at normal and 200% text", () => {
  const SIZES = [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 1024, height: 600 }, { width: 1200, height: 750 }];
  const LONG = "Z".repeat(100);
  for (const size of SIZES) for (const zoom of [100, 200]) {
    it(`${size.width}x${size.height} at ${zoom}% text: nothing clipped, nothing overlapping, touch targets at least 44px on a coarse pointer`, async (ctx) => {
      SKIP(ctx);
      const coarse = size.width < 1000;
      const p = await open({ body: body({ subject: `${LONG}`, summary: `${"Y".repeat(180)} ${"X".repeat(150)}` }) }, size, { ctx: coarse ? { isMobile: true, hasTouch: true } : {} });
      await p.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
      await p.locator("[data-chat-tech] summary").click();
      await p.locator("[data-chat-before] summary").click();
      await p.getByRole("tab", { name: "Microsoft Teams" }).click();
      await copyBtn(p).click();
      await X(p, "clipMode", "deny"); await copyBtn(p).click();
      await paints(p);
      const m = await p.evaluate(() => {
        const root = document.querySelector("[data-updates]")!; const vw = document.documentElement.clientWidth;
        const out: { clipped: string[]; small: string[]; overlaps: string[]; pageOverflow: number; coarse: boolean } = { clipped: [], small: [], overlaps: [], pageOverflow: document.documentElement.scrollWidth - vw, coarse: matchMedia("(pointer: coarse)").matches };
        for (const el of root.querySelectorAll<HTMLElement>("*")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 0.5 || r.left < -0.5) && !el.closest("pre")) out.clipped.push(`${el.tagName}.${String(el.className).slice(0, 40)}`); }
        const hit = [...root.querySelectorAll<HTMLElement>("button, a[href], summary, [role=tab], [role=radio], textarea, pre[tabindex]")].filter((e) => e.getBoundingClientRect().width > 0);
        hit.forEach((e) => { const r = e.getBoundingClientRect(); if (matchMedia("(pointer: coarse)").matches && e.tagName !== "PRE" && e.tagName !== "TEXTAREA" && r.height < 43.5) out.small.push(`${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)} h=${r.height.toFixed(1)}`); });
        for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) { if (hit[i].contains(hit[j]) || hit[j].contains(hit[i])) continue; const a = hit[i].getBoundingClientRect(), b = hit[j].getBoundingClientRect(); const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (w > 1 && h > 1) out.overlaps.push(`${(hit[i].textContent ?? "").trim().slice(0, 20)} x ${(hit[j].textContent ?? "").trim().slice(0, 20)}`); }
        return out;
      });
      expect(m.clipped, `clipped ${size.width}@${zoom}`).toEqual([]); expect(m.overlaps, "overlaps").toEqual([]);
      if (coarse) { expect(m.coarse).toBe(true); expect(m.small, "targets under 44px").toEqual([]); }
      expect(m.pageOverflow, "page overflow").toBeLessThanOrEqual(0);
      expect(await splitOf(p, ["Credentials", "Responsible", "destinations"]), "words kept whole").toEqual([]);
      await close(p);
    });
  }
});

// Settings 09 R1 (M1, M2). Controlled-transport proof only: scripted preview answers and a scripted clipboard against the real Settings page, hook and panel. The clipboard write itself may already have happened when a copy is
// superseded and cannot be cancelled; these tests assert only that no stale on-screen claim (status, fallback text) appears under a different or newer card.
const exact = (j: any, kindIdx: number, target: "text" | "tech", channel: "slack" | "teams") => (target === "text" ? sampleText(j.bundles[kindIdx]) : technicalText(j.bundles[kindIdx], channel));
const fallback = (p: Page) => p.locator("[data-chat-copy-fallback]");
const pending = (p: Page) => X(p, "clipPending") as Promise<number>;
const techBtn = (p: Page) => p.locator("[data-chat-copy-tech]");
const kind = (p: Page, n: string) => p.getByRole("radio", { name: n, exact: true });
const tab = (p: Page, n: string) => p.getByRole("tab", { name: n, exact: true });
const CAPABILITY = /no sender connected|Preview only|not connected|not supported|isn't built|nothing to turn on/i;

describe("R1 M1: explicit contradictory capability evidence on refresh", () => {
  for (const flag of ["senderConnected", "emailSupported"]) {
    it(`a refresh answering ${flag}:true replaces every OFF/unsupported claim with an unconfirmed notice (sample kept, separated), fences pending copies, and Try again recovers read-only`, async (ctx) => {
      SKIP(ctx);
      const p = await open({ clip: "hold" });
      await expect(p.locator("[data-sender-off]")).toBeVisible();
      await techBtn(p).click(); // a copy still pending when the contradiction arrives
      const bad = body(); bad.delivery[flag] = true;
      await X(p, "setDefault", { mode: "ok", body: bad });
      await p.locator("[data-chat-refresh]").click();
      const note = p.locator("[data-chat-stale]");
      await expect(note).toBeVisible();
      await expect(note).toContainText(flag === "senderConnected" ? "chat sender is connected" : "email is supported");
      await expect(note).toContainText("shows no delivery state");
      await expect(p.locator("[data-chat-unconfirmed]")).toContainText("Delivery status unconfirmed.");
      await expect(p.locator("[data-sender-off], [data-chat-availability], [data-chat-copy-fallback]")).toHaveCount(0);
      await expect(root(p)).not.toContainText(CAPABILITY);
      await expect(root(p)).not.toContainText("no retry worker");
      await expect(p.locator("[data-chat-subject]")).toBeVisible(); // retained sample text, labelled apart from any capability claim
      await X(p, "clipReject"); await paints(p, 5); // the held copy ends AFTER the invalidation
      await expect(fallback(p)).toHaveCount(0);
      await expect(announce(p)).not.toContainText(/copied|Copy didn't work/);
      await X(p, "setDefault", { mode: "ok", body: body() });
      const before = await reads(p);
      await p.locator("[data-chat-stale]").getByRole("button", { name: "Try again" }).click();
      await expect(p.locator("[data-sender-off]")).toBeVisible();
      await expect(p.locator("[data-chat-unconfirmed], [data-chat-stale], [data-chat-error]")).toHaveCount(0);
      expect(await reads(p)).toBe(before + 1);
      await noWrites(p);
      await close(p);
    });
  }
  it("controls stay: a 503 keeps the same context's last good preview stale (OFF banner still true), a first-load contradiction shows no OFF claim, and a 401 clears", async (ctx) => {
    SKIP(ctx);
    const p = await open({ body: A() });
    await X(p, "setDefault", { mode: "status", status: 503, body: { ok: false } });
    await p.locator("[data-chat-refresh]").click();
    await expect(p.locator("[data-chat-stale]")).toBeVisible();
    await expect(p.locator("[data-sender-off]")).toBeVisible();
    await expect(p.locator("[data-chat-subject]")).toContainText("PRIVATE EVENT-A PREVIEW");
    await X(p, "setDefault", { mode: "status", status: 401, body: { ok: false } });
    await p.getByRole("button", { name: "Try again" }).first().click();
    await expect(p.locator("[data-chat-error='denied']")).toBeVisible();
    await expect(root(p)).not.toContainText("PRIVATE EVENT-A");
    await close(p);
    const j = body(); j.delivery.senderConnected = true;
    const q = await open({ body: j });
    await expect(q.locator("[data-chat-error='unexpected']")).toBeVisible();
    await expect(q.locator("[data-sender-off]")).toHaveCount(0);
    await expect(root(q)).not.toContainText(CAPABILITY);
    await close(q);
  });
});

describe("R1 M2: a copy completion owns its selection and its own attempt", () => {
  const rejected = async (p: Page) => { await X(p, "clipRejectAt", 0); await paints(p, 5); };
  it("a held REFUSAL after a kind-only change shows no fallback and no status under the new card", async (ctx) => {
    SKIP(ctx);
    const p = await open({ clip: "hold" });
    await techBtn(p).click(); await kind(p, "Call changed").click();
    await rejected(p);
    await expect(fallback(p)).toHaveCount(0);
    await expect(announce(p)).not.toContainText(/copied|Copy didn't work/);
    await expect(kind(p, "Call changed")).toHaveAttribute("aria-checked", "true");
    await close(p);
  });
  it("a held REFUSAL after a channel-only change shows nothing; a held SUCCESS shows no 'copied' claim", async (ctx) => {
    SKIP(ctx);
    const p = await open({ clip: "hold" });
    await techBtn(p).click(); await tab(p, "Microsoft Teams").click();
    await rejected(p);
    await expect(fallback(p)).toHaveCount(0);
    await techBtn(p).click(); await tab(p, "Slack").click();
    await X(p, "clipReleaseAt", 0); await paints(p, 5);
    await expect(announce(p)).not.toContainText(/copied/);
    await close(p);
  });
  it("A -> B -> A: returning to the original selection does not give an older copy its fallback back", async (ctx) => {
    SKIP(ctx);
    const p = await open({ clip: "hold" });
    await techBtn(p).click();
    await kind(p, "Call changed").click(); await tab(p, "Microsoft Teams").click();
    await kind(p, "Plan issued").click(); await tab(p, "Slack").click();
    await rejected(p);
    await expect(fallback(p)).toHaveCount(0);
    await expect(announce(p)).not.toContainText(/copied|Copy didn't work/);
    await close(p);
  });
  it("an older copy finishing AFTER a newer one: the older refusal is silent, and the newer one's exact text and status stay", async (ctx) => {
    SKIP(ctx);
    const j = body();
    const p = await open({ clip: "hold" });
    await techBtn(p).click(); await copyBtn(p).click(); // older = technical, newer = sample text, same selection
    expect(await pending(p)).toBe(2);
    await X(p, "clipRejectAt", 0); await paints(p, 5); // older refused first: nothing may appear
    await expect(fallback(p)).toHaveCount(0);
    await X(p, "clipRejectAt", 0); // newer refused: its own fallback shows its own exact text
    await expect(fallback(p).locator("textarea")).toHaveValue(exact(j, 0, "text", "slack"));
    await expect(announce(p)).toContainText("Copy didn't work");
    await close(p);
    const q = await open({ clip: "hold" });
    await techBtn(q).click(); await copyBtn(q).click();
    await X(q, "clipReleaseAt", 1); // newer succeeds first
    await expect(announce(q)).toContainText("Sample text copied. Nothing was sent.");
    await X(q, "clipRejectAt", 0); await paints(q, 5); // the older refusal arrives later and must not replace it
    await expect(fallback(q)).toHaveCount(0);
    await expect(announce(q)).toContainText("Sample text copied. Nothing was sent.");
    await close(q);
  });
  it("a refresh supersedes a held copy; the same-selection held refusal still shows the exact frozen text for that selection", async (ctx) => {
    SKIP(ctx);
    const j = body();
    const p = await open({ clip: "hold" });
    await techBtn(p).click(); await p.locator("[data-chat-refresh]").click();
    await expect(p.locator("[data-chat-captured]")).toBeVisible(); await paints(p, 3);
    await rejected(p);
    await expect(fallback(p)).toHaveCount(0);
    await tab(p, "Microsoft Teams").click(); await kind(p, "Requirement flagged").click();
    await techBtn(p).click();
    await rejected(p);
    await expect(fallback(p).locator("textarea")).toHaveValue(exact(j, 2, "tech", "teams"));
    await expect(announce(p)).toContainText("Copy didn't work");
    await noWrites(p);
    await close(p);
  });
});
