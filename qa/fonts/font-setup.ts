// Mounted suites only, and only when QA_FONT is set (see vitest.config.ts and ./README.md): give every page the chosen face
// by defining --font-inter, the variable next/font sets in the real app.
import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const font = process.env.QA_FONT;
if (font !== "inter" && font !== "arial") throw new Error(`QA_FONT must be "inter" or "arial", not "${font}"`);

const css = font === "arial"
  ? ":root{--font-inter:Arial}"
  : `@font-face{font-family:'QaInter';font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(path.join(process.cwd(), "qa/fonts/inter-latin.woff2")).toString("base64")}) format('woff2')}:root{--font-inter:'QaInter'}`;
<<<<<<< HEAD
const script = `(() => { const add = () => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(css)}; document.documentElement.appendChild(s); }; if (document.documentElement) add(); else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); add(); } }).observe(document, { childList: true }); })();`;
=======
// Passed to the page as a function and an argument, never built into source text. The function runs in the page.
const add = (text: string) => {
  const apply = () => { const s = document.createElement("style"); s.textContent = text; document.documentElement.appendChild(s); };
  if (document.documentElement) apply();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); apply(); } }).observe(document, { childList: true });
};
>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346

const launch = chromium.launch.bind(chromium);
chromium.launch = (async (options) => {
  const browser = await launch(options);
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
<<<<<<< HEAD
  browser.newContext = async (o) => { const c = await newContext(o); await c.addInitScript(script); return c; };
  browser.newPage = async (o) => { const p = await newPage(o); await p.addInitScript(script); return p; };
=======
  browser.newContext = async (o) => { const c = await newContext(o); await c.addInitScript(add, css); return c; };
  browser.newPage = async (o) => { const p = await newPage(o); await p.addInitScript(add, css); return p; };
>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346
  return browser;
}) as typeof chromium.launch;
