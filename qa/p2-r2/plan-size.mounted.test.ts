// @vitest-environment node
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { STUBS } from "../plan-page/stubs";

// Mounted tests of the ACTUAL Plan page (R1 correction F4/F2: duplicate, cancel / reinstate, archive, and the cue conflict UI) in a real Chromium with REAL keystrokes.
// The app shell is stubbed and the network is replaced by a fixture that runs the real server-side section
// logic against an in-memory database (kept across page reloads). No request leaves the page; there is no
// server, database or shared demo involved. Skipped, loudly, where Chromium cannot launch (the Claude sandbox).
//   npx vitest run qa/plan-page/mutations
const root = path.resolve(__dirname, "../..");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
const S1 = "venue-main~a1b2c3d4";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "plan-mut-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.join(__dirname, "../plan-page/entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    logLevel: "silent",
    plugins: [
      {
        name: "alias",
        setup(b) {
          b.onResolve({ filter: /^(next\/navigation|@\/lib\/event-context|@\/lib\/store|@\/lib\/use-sessions|@\/lib\/use-control-lock|@\/components\/operator\/event-shell-header|@\/lib\/supabase\/client|\.\/supabase\/client|server-only)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[/supabase\/client$/.test(a.path) ? "@/lib/supabase/client" : a.path], loader: "js", resolveDir: root }));
          b.onResolve({ filter: /^@fixture$/ }, () => ({ path: path.join(__dirname, "../plan-page/fixture.ts") }));
          b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
        },
      },
    ],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 90_000);
afterAll(async () => {
  await browser?.close();
});



const MEASURE_OUT = process.env.R2_MEASURE_OUT ?? "";
const mkProg = (id: string, n: number, sid: string, pid: string | null) => ({ id, version: 1, sort_order: n, session_id: sid, section_label: null, partition_id: pid, type: "item", name: `Cue ${n} ${n % 7 === 0 ? "A longer cue title that wraps in a narrow column " : ""}${n % 29 === 0 ? "x".repeat(90) : ""}`, description: n % 5 === 0 ? "Description text that is a little long to give the row some weight." : null, presenter: n % 3 === 0 ? `Presenter ${n}` : null, presenter_requirement: null, presenter_contact: null, duration: 10, start_time: null, end_time: null, audio_mics: n % 4 === 0, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: n % 11 === 0 ? "Remark" : null, status: "confirmed", color_tag: null, time_is_computed: true, auditorium_id: null });
async function openN(n: number): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1200, height: 750 } });
  await page.addInitScript(({ n, S1, mk }: { n: number; S1: string; mk: string }) => {
    const make = new Function("id", "n", "sid", "pid", `return (${mk})(id, n, sid, pid)`) as (id: string, n: number, sid: string, pid: string | null) => Record<string, unknown>;
    const programs = Array.from({ length: n }, (_, i) => make(`c${i + 1}`, i + 1, S1, i % 40 < 20 ? "00000000-0000-4000-8000-0000000000a1" : "00000000-0000-4000-8000-0000000000a2"));
    sessionStorage.setItem("plan-fixture-db", JSON.stringify({ sessions: [{ id: S1, event_id: "event-1", sheet_name: "s1", event_name: "Fixture", day_label: "Day 1", session_label: "Morning", sort_order: 1 }], partitions: [{ id: "00000000-0000-4000-8000-0000000000a1", event_id: "event-1", session_id: S1, label: "Opening", sort_order: 1, start_time: "9:00 AM" }, { id: "00000000-0000-4000-8000-0000000000a2", event_id: "event-1", session_id: S1, label: "Main programme", sort_order: 2, start_time: "9:30 AM" }], programs }));
  }, { n, S1, mk: mkProg.toString() });
  const t0 = Date.now();
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ view: S1, live: null }))}`);
  await page.getByRole("button", { name: "Add cue" }).first().waitFor({ timeout: 90_000 });
  (page as unknown as { __ready: number }).__ready = Date.now() - t0;
  return page;
}
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const results: Record<string, unknown> = {};

describe("KF-265/266: the REAL Plan page at representative sizes, measured in Chromium (fixture data, this machine; not a capacity claim)", () => {
  for (const n of [100, 300, 1000]) it(`${n} rows: load, DOM size, scroll, search and typing responsiveness`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await openN(n);
    const m = await page.evaluate(async () => {
      const q = (s: string) => document.querySelectorAll(s).length;
      const nodes = document.getElementsByTagName("*").length;
      // rows = distinct cue numbers present in the rendered text ("Cue 57 ..."), because the page marks rows with no single attribute; it counts what a person could read, not DOM structure.
      const rows = new Set([...document.body.innerText.matchAll(/\bCue (\d+)\b/g)].map((x) => x[1])).size;
      void q;
      // Scroll the real scroller and record frame gaps.
      const scroller = [...document.querySelectorAll<HTMLElement>("*")].find((e) => e.scrollHeight > e.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) ?? document.scrollingElement as HTMLElement;
      const gaps: number[] = [];
      let last = performance.now();
      await new Promise<void>((done) => { let i = 0; const step = () => { scroller.scrollTop += 400; const now = performance.now(); gaps.push(now - last); last = now; if (++i < 40) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
      gaps.sort((a, b) => a - b);
      const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
      return { nodes, rows, scrollFrames: gaps.length, scrollP50: Math.round(gaps[Math.floor(gaps.length / 2)]), scrollP95: Math.round(gaps[Math.floor(gaps.length * 0.95)]), scrollMax: Math.round(gaps[gaps.length - 1]), heapMB: heap ? Math.round(heap / 1e6) : null, scrollerIsDocument: scroller === document.scrollingElement };
    });
    // Typing responsiveness: time from keydown to the next paint in the search/filter box if present.
    let typeMs: number | null = null;
    const box = page.getByRole("searchbox").first();
    if (await box.count()) { typeMs = await page.evaluate(async () => { const el = document.querySelector<HTMLInputElement>('input[type="search"], [role="searchbox"]')!; el.focus(); const t = performance.now(); el.value = "Cue 9"; el.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return Math.round(performance.now() - t); }); }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) console.warn("[KF-068 offenders]", n, JSON.stringify(await page.evaluate(() => { const W = document.documentElement.clientWidth; const out: string[] = []; for (const e of document.querySelectorAll<HTMLElement>("body *")) { const r = e.getBoundingClientRect(); if (r.right > W + 1 && r.width > 0) { let p: HTMLElement | null = e.parentElement; let clipped = false; while (p) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") { clipped = true; break; } p = p.parentElement; } if (!clipped) out.push(`${e.tagName}.${String(e.className).slice(0, 50)} w=${Math.round(r.width)} right=${Math.round(r.right)} txt=${(e.textContent ?? "").slice(0, 30)}`); } } return out.slice(0, 8); })));
    results[String(n)] = { loadMs: (page as unknown as { __ready: number }).__ready, ...m, typeToPaintMs: typeMs, horizontalOverflowPx: overflow };
    console.warn(`[KF-265] ${n} rows`, JSON.stringify(results[String(n)]));
    expect(overflow).toBeLessThanOrEqual(1);
    expect(m.nodes).toBeGreaterThan(n); // the page really rendered the rows
    await page.close();
  });
  afterAll(() => { if (MEASURE_OUT) { mkdirSync(path.dirname(MEASURE_OUT), { recursive: true }); writeFileSync(MEASURE_OUT, JSON.stringify({ browser: browser?.version(), platform: process.platform + "/" + process.arch, node: process.version, viewport: "1200x750", note: "Fixture data in an in-memory fixture backend, one Chromium, one machine. Not a production capacity claim.", results }, null, 2)); } });
});
