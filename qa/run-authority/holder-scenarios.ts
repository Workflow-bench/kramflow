// Shared scenario bodies for "cached authority metadata is bound to the exact holder", run against BOTH the Run
// controls and the Remote page (each mounted test file supplies its own open()). Real hook, real store, fixture transport.
import { expect } from "@playwright/test";
import type { Page } from "playwright-core";

export const ALICE = "op-alice001", BOB = "op-bob00002", ME = "op-me000001";
export const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
export const now = () => new Date().toISOString();
export const rowWith = (patch: Record<string, unknown>, version = 21) => ({ event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } }, notes_overrides: {}, item_actuals: {}, version, controller_id: null, controller_claimed_at: null, ...patch });
export const authorityFor = (controllerId: string | null, claimedAt: string | null, extra: Record<string, unknown> = {}) => ({ ok: true, serverNow: new Date().toISOString(), controllerId, claimedAt, version: 20, holder: null, request: null, capabilities: { receipts: false }, ...extra });
const strip = (page: Page) => page.locator("[data-authority]");
const ev = (page: Page, code: string) => page.evaluate(code);
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;

/** Records every text the strip ever shows from now on, so "never shown, not even for a frame" can be asserted. */
const watch = (page: Page) =>
  ev(page, `(() => { window.__seen = []; const grab = () => { const el = document.querySelector('[data-authority]'); if (el) window.__seen.push(el.textContent || ''); }; new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true }); window.__from = 0; })()`);
/** Everything the strip showed since the last pushHolder(), i.e. after the identity changed. */
const seen = (page: Page) => page.evaluate<string[]>("window.__seen.slice(window.__from)");
/** Marks "now" and changes the holder in the same synchronous step, so nothing before the change is counted. */
const pushHolder = (page: Page, id: string | null) => ev(page, `window.__from = window.__seen.length; window.__h.push({ controller_id: ${id ? `'${id}'` : "null"}, controller_claimed_at: ${id ? `'${new Date().toISOString()}'` : "null"} })`);

export async function holderChange(open: (cfg: Record<string, unknown>) => Promise<Page>, mode: "fail" | "hang") {
  const page = await open({ row: rowWith({ controller_id: ALICE, controller_claimed_at: ago(3) }), authority: authorityFor(ALICE, ago(3), { holder: { name: "Alice", bound: true } }) });
  await expect(strip(page)).toContainText("Alice has control");
  await watch(page);
  if (mode === "fail") await ev(page, "window.__h.setAuthority(null)");
  else await ev(page, "window.__h.authorityMode('queue')");
  await pushHolder(page, BOB);
  await expect(strip(page)).toContainText("Another operator has control");
  await expect(strip(page)).toContainText("device bob000");
  expect((await seen(page)).filter((t) => t.includes("Alice"))).toEqual([]); // not even for one frame
  await page.waitForTimeout(400);
  await expect(strip(page)).not.toContainText("Alice");
  return page;
}

export async function delayedOldAnswer(open: (cfg: Record<string, unknown>) => Promise<Page>) {
  // Every authority poll is held until the test answers it. The first polls are issued while Alice holds the lease.
  const page = await open({ queueAuthority: true, row: rowWith({ controller_id: ALICE, controller_claimed_at: ago(3) }), authority: null });
  await expect.poll(() => h<number>(page, "(x)=>x.queuedAuthority()")).toBeGreaterThanOrEqual(1);
  const aliceEra = await h<number>(page, "(x)=>x.queuedAuthority()");
  await watch(page);
  await pushHolder(page, BOB);
  await expect.poll(() => h<number>(page, "(x)=>x.queuedAuthority()")).toBeGreaterThanOrEqual(aliceEra + 1); // Bob's poll
  const total = await h<number>(page, "(x)=>x.queuedAuthority()");
  // The Alice-era polls answer LATE, naming Alice, after the holder is already Bob
  for (let i = 0; i < aliceEra; i++) {
    await ev(page, `window.__h.answerAuthority(${i}, ${JSON.stringify(authorityFor(ALICE, now(), { holder: { name: "Alice", bound: true }, request: { fromClientId: "op-req22222", name: "Priya", at: ago(5) } }))})`);
  }
  await page.waitForTimeout(400);
  await expect(strip(page)).toContainText("Another operator has control");
  await expect(strip(page)).not.toContainText("Alice");
  expect((await seen(page)).filter((t) => t.includes("Alice") || t.includes("Priya"))).toEqual([]);
  // Bob's own poll answers: only now may his name show
  await ev(page, `window.__h.answerAuthority(${total - 1}, ${JSON.stringify(authorityFor(BOB, now(), { holder: { name: "Bob", bound: true } }))})`);
  await expect(strip(page)).toContainText("Bob has control");
  await page.close();
}

export async function releaseReclaim(open: (cfg: Record<string, unknown>) => Promise<Page>) {
  const page = await open({ row: rowWith({ controller_id: ALICE, controller_claimed_at: ago(3) }), authority: authorityFor(ALICE, ago(3), { holder: { name: "Alice", bound: true } }) });
  await expect(strip(page)).toContainText("Alice has control");
  await watch(page);
  await ev(page, "window.__h.setAuthority(null)");
  await pushHolder(page, null);
  await expect(strip(page)).toHaveAttribute("data-authority", "none");
  await pushHolder(page, ALICE); // reclaimed by the same device, no confirmation yet
  await expect(strip(page)).toContainText("Another operator has control");
  expect((await seen(page)).filter((t) => t.includes("Alice"))).toEqual([]);
  await page.close();
}

export async function requestScoping(open: (cfg: Record<string, unknown>) => Promise<Page>) {
  const req = { fromClientId: "op-req22222", name: "Priya", at: ago(10) };
  const page = await open({ row: rowWith({ controller_id: ME, controller_claimed_at: ago(3) }), authority: authorityFor(ME, ago(3), { request: req }) });
  await expect(strip(page)).toContainText("Priya asks for control.");
  await watch(page);
  await ev(page, "window.__h.setAuthority(null)");
  await pushHolder(page, null);
  await pushHolder(page, ME); // my own lease again, poll failing
  await expect(strip(page)).toHaveAttribute("data-authority", "mine");
  await expect(strip(page)).not.toContainText("Priya");
  expect((await seen(page)).filter((t) => t.includes("Priya"))).toEqual([]);
  await page.close();
}

/** Metadata ages out after 40 s of MONOTONIC time even while the holder is unchanged and polls keep failing. */
export async function expiry(open: (cfg: Record<string, unknown>) => Promise<Page>) {
  const page = await open({ row: rowWith({ controller_id: ALICE, controller_claimed_at: ago(3) }), authority: authorityFor(ALICE, ago(3), { holder: { name: "Alice", bound: true } }) });
  await expect(strip(page)).toContainText("Alice has control");
  await ev(page, "window.__h.setAuthority(null)"); // every later poll fails; the heartbeat keeps the lease fresh
  const keepAlive = setInterval(() => void page.evaluate(`window.__h.push({ controller_id: '${ALICE}', controller_claimed_at: '${now()}' })`).catch(() => {}), 5_000);
  try {
    await expect(strip(page)).toContainText("Another operator has control", { timeout: 60_000 });
    await expect(strip(page)).not.toContainText("Alice");
  } finally {
    clearInterval(keepAlive);
  }
  await page.close();
}
