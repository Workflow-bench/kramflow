// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 120_000 });
// R2: a member's access is removed while the Run page stays open. The real Run page, store, command client and access guard;
// the server's answers are scripted (403/404 once window.__denied is set). SYNTHETIC transport.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'checking',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
STUBS["@/lib/display-engine/store"] = STUBS["@/lib/display-engine/store"].replace("state:{registry:{},groups:[],speakerReady:{}}", "state:{registry:{},groups:[],speakerReady:{},broadcasts:{active:[],scheduled:[],history:[]}}");
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-run-access.tsx", path.join(__dirname, "access-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001";
const now = () => new Date().toISOString();
const row = { event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version: 20, controller_id: ME, controller_claimed_at: now() };
async function open(): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = []; (p as any).__errors = errors; p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", eventName: "Private Gala 2027", row, authority: { ok: true, serverNow: now(), controllerId: ME, claimedAt: now(), version: 20, holder: null, request: null, capabilities: { receipts: false } } }))}`);
  await p.locator("[data-shell-header]").waitFor();
  await expect(p.getByText("Private Gala 2027").first()).toBeVisible();
  await p.waitForTimeout(400);
  return p;
}
const patches = (p: Page) => p.evaluate(() => (window as any).__h.calls().filter((c: any) => c.method === "PATCH").length) as Promise<number>;
const patchIndex = (p: Page, n: number) => p.evaluate((k) => { const all = (window as any).__h.calls(); let seen = -1; for (let i = 0; i < all.length; i++) if (all[i].method === "PATCH" && ++seen === k) return i; return -1; }, n);

describe("access withdrawn while the Run page stays open", () => {
  it("a refused command confirms the loss: the event's name, shows and controls are withdrawn and nothing more is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    expect(await p.getByText("Private Gala 2027").filter({ visible: true }).count()).toBeGreaterThan(0); // control: the filter sees it now
    expect(await p.getByText("Morning").filter({ visible: true }).count()).toBeGreaterThan(0);
    await p.getByRole("button", { name: /Next cue/i }).first().click();
    await expect.poll(() => patches(p)).toBe(1);
    await p.evaluate(() => { (window as any).__denied = true; });
    const i = await patchIndex(p, 0);
    await p.evaluate((j) => (window as any).__h.json(j, 403, { ok: false, error: "Forbidden" }), i);
    await expect(p.locator("[data-access-withdrawn=view]")).toBeVisible();
    await expect(p.getByText("Private Gala 2027").filter({ visible: true })).toHaveCount(0);
    await expect(p.getByText("Morning").filter({ visible: true })).toHaveCount(0);
    await expect(p.locator("[data-event-content=withdrawn]")).toHaveAttribute("inert", "");
    await expect(p.getByRole("button", { name: /Next cue/i })).toHaveCount(0);
    // A stale control (or script) cannot act: the request is refused here and never reaches the network.
    const before = await patches(p);
    const r = await p.evaluate(async () => { const x = await fetch("/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-1", action: "next" }) }); return { s: x.status, j: await x.json() }; });
    expect(r).toMatchObject({ s: 403, j: { code: "access_withdrawn" } });
    expect(await patches(p)).toBe(before);
    // An older answer or a late realtime push cannot bring the content back.
    await p.evaluate(() => { (window as any).__denied = false; (window as any).__h.push({ active_session_id: "session-a" }); });
    await p.waitForTimeout(800);
    await expect(p.locator("[data-access-withdrawn=view]")).toBeVisible();
    await expect(p.getByText("Private Gala 2027").filter({ visible: true })).toHaveCount(0);
    expect((p as any).__errors).toEqual([]);
    await p.close();
  });
  it("a refusal of something else (not this event) does not withdraw anything", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await p.evaluate(async () => { await fetch("/api/programs/missing-cue", { method: "PATCH", body: JSON.stringify({ eventId: "event-1" }) }); });
    await p.waitForTimeout(800);
    await expect(p.locator("[data-access-withdrawn]")).toHaveCount(0);
    await expect(p.getByText("Private Gala 2027").first()).toBeVisible();
    await p.close();
  });
});
