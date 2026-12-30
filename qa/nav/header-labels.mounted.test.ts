// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { brokenWords } from "../legibility";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// The header's labels are how an operator knows which event, session and page they are on, and they open the three switchers. On a
// phone and with enlarged text they are read in full without hover: wrapped on whole words, never ended with an ellipsis.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'checking',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
STUBS["@/lib/display-engine/store"] = STUBS["@/lib/display-engine/store"].replace("state:{registry:{},groups:[],speakerReady:{}}", "state:{registry:{},groups:[],speakerReady:{},broadcasts:{active:[],scheduled:[],history:[]},displays:[]}");

const SHOTS = process.env.HEADER_SHOTS_DIR ?? "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare("../nav/entry-header-labels.tsx", path.join(__dirname, "../run-authority/fixture.ts"));
  ({ browser, skipReason } = prepared);
}, 180_000);
afterAll(async () => { await prepared?.close(); }, 60_000);
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const ME = "op-me000001";
async function open(width: number, zoom: number): Promise<Page> {
  const now = new Date().toISOString();
  const cfg = { row: { event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null, controller_id: ME, controller_claimed_at: now, progress_by_session: { "session-a": { currentOrder: 2, startedAt: now } } },
    authority: { ok: true, serverNow: now, controllerId: ME, claimedAt: now, version: 20, holder: null, request: null, capabilities: { claim: true, receipts: false } }, uid: "user-aaaa" };
  const page = await browser!.newPage({ viewport: { width, height: 800 } });
  await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  await expect(page.locator("[data-event-trigger]")).toContainText("Annual International Leadership Conference");
  if (zoom !== 100) await page.evaluate((z) => { document.documentElement.style.fontSize = `${z}%`; }, zoom);
  await page.waitForTimeout(300);
  return page;
}

describe("header labels are read in full without hover", () => {
  for (const width of [320, 390]) for (const zoom of [100, 200]) {
    it(`${width}px at ${zoom}% text: no ellipsis, no split word, every switcher inside the window and reachable by keyboard`, async (ctx) => {
      if (SKIP(ctx)) return;
      const page = await open(width, zoom);
      const state = await page.evaluate(() => {
        const header = document.querySelector("[data-shell-header]")!;
        const clipped: string[] = [];
        for (const el of header.querySelectorAll<HTMLElement>("*")) {
          const s = getComputedStyle(el);
          if (el.closest(".sr-only") || !el.getClientRects().length) continue;
          const ends = s.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1;
          const clamped = s.webkitLineClamp !== "none" && el.scrollHeight > el.clientHeight + 1;
          if (ends || clamped) clipped.push(el.textContent!.trim());
        }
        const vw = document.documentElement.clientWidth;
        const outside = ["[data-event-trigger]", "[data-session-picker-role=active]", "[data-nav-trigger]"].filter((q) => {
          const r = document.querySelector(q)?.getBoundingClientRect();
          return !r || r.width < 1 || r.left < -0.5 || r.right > vw + 0.5;
        });
        return { clipped, outside, sideways: document.documentElement.scrollWidth > vw };
      });
      expect(state).toEqual({ clipped: [], outside: [], sideways: false });
      // The session trigger's chevron stays beside the session's name: it says the name is a switcher.
      const [name, chevron] = await page.locator("[data-session-picker-role=active]").evaluate((b) => [b.children[1], b.children[2]].map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }));
      expect(chevron.top < name.bottom && chevron.bottom > name.top, "chevron on the name's line").toBe(true);
      expect((await brokenWords(page)).filter((w) => ["Annual", "Leadership", "Conference", "International", "Morning", "Navigate:", "Active"].includes(w))).toEqual([]);
      const wanted = new Set(["data-event-trigger", "data-session-picker-role", "data-nav-trigger"]);
      for (let i = 0; i < 30 && wanted.size; i++) {
        await page.keyboard.press("Tab");
        for (const name of [...wanted]) if (await page.evaluate((a) => !!document.activeElement?.hasAttribute(a), name)) wanted.delete(name);
      }
      expect([...wanted]).toEqual([]);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `header-${width}-${zoom}.png`) });
      await page.close();
    }, 90_000);
  }
});
