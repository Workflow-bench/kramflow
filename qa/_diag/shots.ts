// Diagnostic branch only: one screenshot per (test, viewport width, text size) as each narrow or enlarged page is closed.
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { expect } from "vitest";

const OUT = process.env.DIAG_OUT ?? "diag-out";
mkdirSync(OUT, { recursive: true });
const seen = new Set<string>();
const launch = chromium.launch.bind(chromium);
chromium.launch = (async (o = {}) => {
  const b = await launch(o);
  const wrap = (p: Page) => {
    const close = p.close.bind(p);
    p.close = async (x) => {
      try {
        const v = p.viewportSize()!;
        const size = await p.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize)));
        const name = `${(expect.getState().currentTestName ?? "t").replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}-${v.width}x${v.height}-${size}px`;
        if ((v.width <= 390 && size > 16) && !seen.has(name)) { seen.add(name); await p.screenshot({ path: `${OUT}/${name}.png` }); }
      } catch { /* a screenshot never decides a result */ }
      return close(x);
    };
    return p;
  };
  const nc = b.newContext.bind(b); b.newContext = async (x) => { const c = await nc(x); const n = c.newPage.bind(c); c.newPage = async () => wrap(await n()); return c; };
  const np = b.newPage.bind(b); b.newPage = async (x) => wrap(await np(x));
  return b;
}) as typeof chromium.launch;
