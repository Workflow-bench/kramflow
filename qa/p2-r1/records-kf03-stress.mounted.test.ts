// @vitest-environment node
import path from "node:path";
import { type BrowserContext, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 180_000 });
// KF-03: the read-merge-write cycle on the shared queue is not atomic in localStorage. Several tabs hammer the SAME merge code (lib/queue/shared-store.ts) at once; afterwards storage and every
// tab must hold exactly the notes that were added and not removed, and no removed note may have come back. Run with Web Locks (cycles one after another) and without (merge and repair only).
let prepared: Prepared; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-queue-stress.tsx"), path.join(__dirname, "../run-authority/fixture.ts")); skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const uuid = (n: number, tab: number) => `${String(tab).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Doc = { entries: { id: string; state: string }[]; gone: Record<string, number> };

async function tab(ctx: BrowserContext): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(`file://${path.join(prepared.dir, "index.html")}`);
  await page.waitForFunction("!!window.__q");
  return page;
}
const q = <T,>(p: Page, e: string) => p.evaluate(`window.__q.${e}`) as Promise<T>;

for (const withLocks of [true, false]) {
  describe(`${withLocks ? "with" : "without"} Web Locks`, () => {
    it(`${withLocks ? "three" : "three"} tabs adding and removing notes at once: nothing is lost, nothing removed comes back`, async (c) => {
      if (SKIP(c)) return;
      const ctx = await prepared.browser!.newContext();
      if (!withLocks) await ctx.addInitScript(() => { Object.defineProperty(navigator, "locks", { value: undefined, configurable: true }); });
      try {
        const pages = await Promise.all([tab(ctx), tab(ctx), tab(ctx)]);
        expect(await q<boolean>(pages[0], "hasLocks()")).toBe(withLocks);
        const CYCLES = 60;
        const results = await Promise.all(pages.map((p, t) => p.evaluate(async ([tabNo, cycles]) => {
          const api = (window as unknown as { __q: { add(n: number, t: number): Promise<boolean>; remove(n: number, t: number): Promise<boolean> } }).__q;
          const failed: string[] = [];
          for (let n = 1; n <= cycles; n++) {
            if (!(await api.add(n, tabNo))) failed.push(`add ${n}`);
            if (n >= 3 && !(await api.remove(n - 2, tabNo))) failed.push(`remove ${n - 2}`); // keep the last two of each tab
          }
          return failed;
        }, [t + 1, CYCLES] as const)));
        expect(results.flat()).toEqual([]);
        // let the storage events of the last writes reach every tab and be merged
        await pages[0].waitForTimeout(800);
        for (const p of pages) await q(p, "adopt()");
        await pages[0].waitForTimeout(300);
        const liveExpected = [1, 2, 3].flatMap((t) => [CYCLES - 1, CYCLES].map((n) => uuid(n, t))).sort();
        const goneExpected = [1, 2, 3].flatMap((t) => Array.from({ length: CYCLES - 2 }, (_, i) => uuid(i + 1, t))).sort();
        const stored = await q<Doc>(pages[0], "stored()");
        const resurrected = stored.entries.map((e) => e.id).filter((id) => goneExpected.includes(id));
        expect(resurrected, "removed notes that came back").toEqual([]);
        expect(stored.entries.map((e) => e.id).sort(), "stored entries").toEqual(liveExpected);
        for (const [i, p] of pages.entries()) {
          const mem = await q<Doc>(p, "mem()");
          expect(mem.entries.map((e) => e.id).sort(), `tab ${i + 1} memory`).toEqual(liveExpected);
        }
        console.log(`[kf03-stress] locks=${withLocks} tabs=3 cycles=${CYCLES} repairs=${(await Promise.all(pages.map((p) => q<number>(p, "repairs()")))).join(",")} live=${stored.entries.length} gone=${Object.keys(stored.gone).length}`);
      } finally { await ctx.close(); }
    });
  });
}
