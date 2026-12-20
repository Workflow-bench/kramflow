// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { countdownState } from "../legibility";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// The operator countdown on the ACTUAL Run and Remote pages, and alone at every figure length: a number is never split, never cut
// and never widens the page, at 100% and 200% text.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'checking',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
STUBS["@/lib/display-engine/store"] = STUBS["@/lib/display-engine/store"].replace("state:{registry:{},groups:[],speakerReady:{}}", "state:{registry:{},groups:[],speakerReady:{},broadcasts:{active:[],scheduled:[],history:[]},displays:[]}");

const SHOTS = process.env.COUNTDOWN_SHOTS_DIR ?? "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let run: Prepared, remote: Prepared, alone: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  const fixture = path.join(__dirname, "../run-authority/fixture.ts");
  run = await prepare("../nav/entry-run.tsx", fixture);
  remote = await prepare(path.join(__dirname, "../remote/entry.tsx"), fixture);
  alone = await prepare("../nav/entry-countdown.tsx", fixture);
  ({ browser, skipReason } = run);
}, 180_000);
afterAll(async () => { await run?.close(); await remote?.close(); await alone?.close(); }, 60_000);
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001";
async function open(where: Prepared, cfg: Record<string, unknown>, width: number, zoom: number): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width, height: 800 } });
  await page.goto(`file://${path.join(where.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await page.locator("main").first().waitFor();
  if (zoom !== 100) await page.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
  return page;
}
// The fixture's cue lasts 10 minutes, so a start this long ago gives the stated overtime.
const live = (agoSeconds: number) => {
  const now = new Date().toISOString();
  return { row: { event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, controller_id: ME, controller_claimed_at: now, progress_by_session: { "session-a": { currentOrder: 2, startedAt: new Date(Date.now() - agoSeconds * 1000).toISOString() } } },
    authority: { ok: true, serverNow: now, controllerId: ME, claimedAt: now, version: 20, holder: null, request: null, capabilities: { claim: true, receipts: false } }, uid: "user-aaaa", runId: "44444444-4444-4444-8444-444444444444" };
};
const AGO = { remaining: 60, "overtime, minutes": 600 + 504, "overtime, hours": 600 + 3723, "overtime, many days": 600 + 49 * 86_400 };
const SHOWN = { remaining: /^0[89]:\d\d$/, "overtime, minutes": /^\+08:\d\d$/, "overtime, hours": /^\+1:0\d:\d\d$/, "overtime, many days": /^\+49d\s*00:00:\d\d$/ };

for (const zoom of [100, 200]) {
  describe(`countdown at ${zoom}% text`, () => {
    for (const surface of ["Run", "Remote"] as const) {
      it(`${surface}: whole, inside and the page not widened, at 320 and 390`, async (ctx) => {
        if (SKIP(ctx)) return;
        const bad: string[] = [];
        for (const width of [320, 390]) for (const [name, ago] of Object.entries(AGO)) {
          const page = await open(surface === "Run" ? run : remote, live(ago), width, zoom);
          await expect(page.locator("p", { hasText: /^\s*\+?(\d+d\s*)?\d{1,4}(:\d\d)+\s*$/ }).first()).toBeVisible();
          await page.waitForTimeout(300);
          const state = await countdownState(page);
          if (!state.figures.some((f) => SHOWN[name as keyof typeof SHOWN].test(f.text))) bad.push(`${width} ${name}: not shown (${state.figures.map((f) => f.text).join(",")})`);
          bad.push(...state.problems.map((p) => `${width} ${name}: ${p}`));
          if (SHOTS && state.figures.length) {
            await page.locator("[data-countdown]").scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(SHOTS, `${surface}-${width}-${zoom}-${name.replace(/[^a-z]+/g, "-")}.png`) });
          }
          await page.close();
        }
        expect(bad).toEqual([]);
      }, 120_000);
    }
    it("alone: every length in both directions; the type size is kept whenever the figure fits", async (ctx) => {
      if (SKIP(ctx)) return;
      const bad: string[] = [];
      for (const width of [320, 390, 1024]) for (const seconds of [0, 504, 3723, 36_000, 359_999, 360_000, 4_181_492, 86_400_000]) for (const over of [false, true]) {
        const page = await open(alone, { seconds: over ? -seconds : seconds, over, size: "var(--text-console-headline)" }, width, zoom);
        await page.locator("[data-countdown]").waitFor();
        const state = await countdownState(page);
        const token = 48 * zoom / 100;
        const column = Math.min(width - 32 * zoom / 100, 320 * zoom / 100);
        const text = state.figures[0]?.text ?? "";
        bad.push(...state.problems.map((p) => `${width} ${seconds} ${over ? "over" : "left"}: ${p}`));
        // A figure no wider than five tabular digits at the token size must be drawn at the token size.
        if (text.length * token * 0.66 <= column && Math.abs((state.figures[0]?.size ?? 0) - token) > 0.5) bad.push(`${width} ${text}: ${state.figures[0]?.size}px, token ${token}px`);
        // Limited by the column means filling it. Measured, it takes 96% to 99% (text widths round differently per platform); the
        // old estimate left Inter at 94% to 96% and the fallback face at 85%, which is the waste this guards against.
        const fill = await page.locator("[data-countdown]").evaluate((p) => { return Math.max(...[...p.children].map((line) => { const r = document.createRange(); r.selectNodeContents(line); return r.getBoundingClientRect().width; })) / p.parentElement!.getBoundingClientRect().width; });
        if ((state.figures[0]?.size ?? 0) < token - 0.5 && fill < 0.93) bad.push(`${width} ${text}: limited by the column but only fills ${(fill * 100).toFixed(0)}% of it`);
        if (state.figures.length !== 1) bad.push(`${width} ${seconds}: ${state.figures.length} figures`);
        await page.close();
      }
      expect(bad).toEqual([]);
    }, 120_000);
  });
}

// A figure that merely fits is not enough: enlarging the text must enlarge the countdown, or at the least never shrink it.
describe("countdown: enlarged text enlarges the figure", () => {
  for (const surface of ["Run", "Remote"] as const) {
    it(`${surface}: larger at 200% than at 100%, and 150% in between, at 320, 390, 1024 and 1280`, async (ctx) => {
      if (SKIP(ctx)) return;
      const bad: string[] = [];
      for (const width of [320, 390, 1024, 1280]) for (const [name, ago] of Object.entries(AGO)) {
        const sizes: number[] = [];
        let filled = 0; // how much of its column the widest line takes at 100%
        for (const zoom of [100, 150, 200]) {
          const page = await open(surface === "Run" ? run : remote, live(ago), width, zoom);
          await expect(page.locator("[data-countdown]")).toBeVisible();
          await page.waitForTimeout(300);
          const figure = await page.locator("[data-countdown]").evaluate((p) => {
            // The text of each line, not the line's block (which is as wide as the column).
            const widest = Math.max(...[...p.children].map((line) => { const r = document.createRange(); r.selectNodeContents(line); return r.getBoundingClientRect().width; }));
            return { size: parseFloat(getComputedStyle(p).fontSize), filled: widest / p.parentElement!.getBoundingClientRect().width };
          });
          sizes.push(figure.size);
          if (zoom === 100) filled = figure.filled;
          await page.close();
        }
        const [at100, at150, at200] = sizes;
        // A figure that already fills its column at 100% cannot grow; it still must not shrink. Every other one grows.
        // 0.97: beside the desktop side panel a column can lose a few pixels between 150% and 200% (65px to 64px).
        const grows = filled > 0.85 ? 0.99 : 1.1;
        if (at150 < at100 * grows || at200 < at100 * grows || at200 < at150 * 0.97) bad.push(`${width} ${name}: ${sizes.map((n) => n.toFixed(1)).join(" / ")}px`);
      }
      expect(bad).toEqual([]);
    }, 240_000);
  }
});
