// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi, expect as V } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 120_000 });
// R3-F1 positive evidence: only the route's own success envelope naming this event releases a newly signed-in context.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/access-confirm-entry.tsx", path.join(__dirname, "access-confirm-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

async function load(): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = []; (p as any).__errors = errors; p.on("pageerror", (e) => errors.push(String(e)));
  await p.clock.install();
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa" }))}`);
  await expect(p.locator("[data-private=event-1]")).toBeVisible();
  return p;
}
const done = async (p: Page) => { V((p as any).__errors).toEqual([]); await p.close(); };
const settle = async (p: Page, ms = 100) => { await p.clock.runFor(ms); await p.evaluate(() => new Promise<void>((r) => setTimeout(r, 0))); };
const reply = (p: Page, c: { body?: string; stall?: boolean; status?: number } | undefined) => p.evaluate((x) => { (window as any).__confirm = x; }, c);
const switchUser = async (p: Page, id: string) => { await p.evaluate((x) => (window as any).__setUser(x), id); await settle(p); };
const write = (p: Page) => p.evaluate(async () => (await fetch("/api/events/event-1/guard-write", { method: "POST", body: JSON.stringify({ eventId: "event-1" }) })).status);
const writes = (p: Page) => p.evaluate(() => (window as any).__g.writes.length as number);
const GOOD = JSON.stringify({ ok: true, event: { id: "event-1", name: "x" } });
const hidden = async (p: Page) => {
  await expect(p.locator("[data-access-checking]")).toBeVisible();
  await expect(p.locator("[data-private=event-1]")).toBeHidden();
  await expect(p.locator("[data-portal-private=event-1]")).toBeHidden();
  await expect(p.locator("[data-access-withdrawn]")).toHaveCount(0); // unknown, never "revoked"
  V(await p.evaluate(() => (window as any).__withdrawn("event-1"))).toBe(false);
};
const shown = async (p: Page) => {
  await expect(p.locator("[data-access-checking]")).toHaveCount(0);
  await expect(p.locator("[data-private=event-1]")).toBeVisible();
  await expect(p.locator("[data-portal-private=event-1]")).toBeVisible();
};

describe("R3-F1: a 200 that does not confirm this event keeps a new identity out", () => {
  const BAD: [string, { body?: string; stall?: boolean }][] = [
    ["empty object", { body: "{}" }], ["array", { body: "[]" }], ["ok without event", { body: '{"ok":true}' }],
    ["wrong event", { body: '{"ok":true,"event":{"id":"event-2"}}' }], ["event without id", { body: '{"ok":true,"event":{}}' }],
    ["error envelope", { body: '{"error":"Event read unavailable"}' }], ["explicit ok false", { body: '{"ok":false}' }],
    ["contradictory", { body: '{"ok":true,"error":"x","event":{"id":"event-1"}}' }], ["malformed JSON", { body: '{"ok":tr' }],
    ["not JSON", { body: "<html>login</html>" }], ["stalled body", { stall: true }],
  ];
  for (const [name, c] of BAD) {
    it(`${name}: stays checking, nothing private shown, no server write; a later matching read recovers without a write`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await load();
      await reply(p, c); await switchUser(p, "user-bbbb");
      if (c.stall) { await p.clock.fastForward(10_500); await settle(p); }
      await hidden(p);
      await p.locator("[data-access-recheck]").click(); await settle(p);
      if (c.stall) { await p.clock.fastForward(10_500); await settle(p); }
      await hidden(p);
      V(await writes(p)).toBe(0);
      await reply(p, { body: GOOD }); await p.locator("[data-access-recheck]").click(); await settle(p);
      await shown(p);
      V(await writes(p)).toBe(0);
      await done(p);
    });
  }
  for (const status of [401, 403, 404]) {
    it(`a real ${status} for the new identity still withdraws and refuses writes`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await load();
      await reply(p, { body: '{"ok":false}', status }); await switchUser(p, "user-bbbb");
      await expect(p.locator("[data-access-withdrawn=view]")).toBeVisible(); await expect(p.locator("[data-private=event-1]")).toBeHidden();
      V(await write(p)).toBe(403); V(await writes(p)).toBe(0);
      await done(p);
    });
  }
  it("an already verified context: an invalid refresh is unknown, neither revocation nor a new context; a later refusal still withdraws", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load();
    await reply(p, { body: "{}" }); await p.clock.runFor(30_500); await settle(p);
    await shown(p); await expect(p.locator("[data-access-withdrawn]")).toHaveCount(0);
    V(await write(p)).toBe(200);
    await reply(p, { body: '{"ok":false}', status: 404 }); await p.clock.runFor(30_000); await settle(p);
    await expect(p.locator("[data-access-withdrawn=view]")).toBeVisible();
    await done(p);
  });
  it("the matching envelope releases checking at once", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await load();
    await reply(p, { body: GOOD }); await switchUser(p, "user-bbbb");
    await shown(p);
    await done(p);
  });
});
