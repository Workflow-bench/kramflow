// Diagnostic branch only (never merged): on a failed test, record geometry, fonts, a screenshot and the page timeline.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterEach } from "vitest";

const OUT = process.env.DIAG_OUT ?? "diag-out";
mkdirSync(OUT, { recursive: true });
const browsers: Browser[] = [];
const events: string[] = [];
const watch = (p: Page) => { p.on("console", (m) => { if (m.text().startsWith("TL ")) events.push(m.text()); }); p.on("framenavigated", (f) => { if (f === p.mainFrame()) events.push("NODE navigated " + f.url().slice(0, 60)); }); return p; };
const TIMELINE = `(() => {
  const raw = Storage.prototype.setItem; const doc = Math.random().toString(36).slice(2, 6); const at = () => Math.round(performance.timeOrigin + performance.now()) % 1000000;
  const log = (m) => { try { const t = JSON.parse(sessionStorage.getItem("__tl") || "[]"); t.push(at() + " [" + doc + "] " + m); raw.call(sessionStorage, "__tl", JSON.stringify(t.slice(-200))); } catch {} const ua = navigator.userActivation; console.debug("TL " + at() + " [" + doc + "] " + m + " | act=" + (ua ? +ua.isActive + "/" + +ua.hasBeenActive : "?") + " len=" + history.length + " st=" + JSON.stringify(history.state && history.state.kfCueEditor || null) + " " + location.href.slice(0, 40)); };
  for (const e of ["pagehide", "beforeunload", "pageshow"]) addEventListener(e, () => log(e + " onLine=" + navigator.onLine), true);
  log("doc onLine=" + navigator.onLine + " len=" + history.length);
  for (const e of ["online", "offline"]) addEventListener(e, () => log("event:" + e + " onLine=" + navigator.onLine), true);
  addEventListener("popstate", (e) => log("popstate state=" + JSON.stringify(e.state) + " len=" + history.length), true);
  for (const m of ["pushState", "replaceState", "back", "forward", "go"]) { const o = history[m].bind(history); history[m] = (...a) => { log("history." + m + " " + JSON.stringify(a[0] ?? null)); return o(...a); }; }
  addEventListener("keydown", (e) => log("key " + e.key), true);
  addEventListener("focusin", (e) => log("focus " + e.target.tagName + " " + (e.target.getAttribute?.("aria-label") || e.target.textContent || "").trim().slice(0, 30)), true);
  Storage.prototype.setItem = function (k, v) { if (/queue/i.test(k)) log("store queue " + (String(v).match(/"state":"(\\w+)"/g) || []).join(",") + " onLine=" + navigator.onLine + " via " + String(new Error().stack).split("\\n").slice(2, 7).map((l) => l.trim().split(" ")[1]).join("<")); return raw.call(this, k, v); };
  const f = window.fetch; window.fetch = function (u, o) { log("fetch " + ((o && o.method) || "GET") + " " + String(u).slice(0, 80) + " onLine=" + navigator.onLine); return f.apply(this, arguments).then((r) => { log("fetch-ok " + r.status); return r; }, (e) => { log("fetch-fail " + e.message); throw e; }); };
  new MutationObserver(() => { const n = document.querySelectorAll("[role=dialog],[role=alertdialog]"); const s = [...n].map((d) => d.getAttribute("role")).join("+"); if (s !== window.__dlg) { window.__dlg = s; log("dialogs [" + s + "]"); } }).observe(document, { childList: true, subtree: true });
})();`;

const launch = chromium.launch.bind(chromium);
chromium.launch = (async (o = {}) => {
  const b = await launch(o);
  browsers.push(b);
  const nc = b.newContext.bind(b);
  b.newContext = async (opts) => { const c = await nc(opts); await c.addInitScript(TIMELINE); const n = c.newPage.bind(c); c.newPage = async () => watch(await n()); return c; };
  const np = b.newPage.bind(b);
  b.newPage = async (opts) => { const p = await np(opts); await p.addInitScript(TIMELINE); return watch(p); };
  return b;
}) as typeof chromium.launch;

export async function dumpPage(p: Page, tag: string) {
  const info = await p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const desc = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName.toLowerCase(), cls: (e.getAttribute("class") ?? "").slice(0, 160), text: (e.textContent ?? "").trim().slice(0, 50), label: e.getAttribute("aria-label"), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], sw: e.scrollWidth, cw: e.clientWidth, minW: s.minWidth, maxW: s.maxWidth, flex: s.flex, wrap: s.flexWrap, ws: s.whiteSpace, ow: s.overflowWrap, ox: s.overflowX, font: s.fontFamily.slice(0, 80), size: s.fontSize }; };
    const all = [...document.querySelectorAll("body *")];
    const past = all.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 0.5; });
    const clipped = all.filter((e) => { const s = getComputedStyle(e); return s.overflowX !== "visible" && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1; });
    const card = all.filter((e) => { const c = e.closest("[data-next-call],[data-other-call],[data-briefing]"); return c && c !== e && e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1; });
    return { vw, vh: innerHeight, docW: document.documentElement.scrollWidth, rootFont: getComputedStyle(document.documentElement).fontSize, bodyFont: getComputedStyle(document.body).fontFamily, ua: navigator.userAgent,
      past: past.slice(0, 40).map((e) => ({ ...desc(e), chain: [e.parentElement, e.parentElement?.parentElement].filter(Boolean).map((x) => desc(x as Element)) })), clipped: clipped.slice(0, 20).map(desc), outsideCard: card.slice(0, 10).map((e) => ({ ...desc(e), card: desc(e.closest("[data-next-call],[data-other-call],[data-briefing]")!) })), timeline: JSON.parse(sessionStorage.getItem("__tl") || "[]") as string[] };
  });
  let fonts: unknown = null;
  try {
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "button, p, span, h1" });
    const seen: Record<string, number> = {};
    for (const nodeId of nodeIds.slice(0, 40)) for (const f of (await cdp.send("CSS.getPlatformFontsForNode", { nodeId })).fonts) seen[f.familyName] = (seen[f.familyName] ?? 0) + f.glyphCount;
    fonts = seen;
  } catch (e) { fonts = String(e); }
  writeFileSync(`${OUT}/${tag}.json`, JSON.stringify({ ...info, platformFonts: fonts }, null, 1));
  await p.screenshot({ path: `${OUT}/${tag}.png` }).catch(() => {});
}
(globalThis as unknown as { __dumpPage: typeof dumpPage }).__dumpPage = dumpPage;

let n = 0;
afterEach(async (ctx) => {
  if (ctx.task.result?.state !== "fail") return;
  const name = ctx.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
  writeFileSync(`${OUT}/${name}-${process.env.DIAG_RUN ?? "0"}-events.txt`, events.slice(-120).join("\n"));
  for (const b of browsers) for (const c of b.isConnected() ? b.contexts() : []) for (const p of c.pages()) await dumpPage(p, `${name}-${process.env.DIAG_RUN ?? "0"}-${n++}`).catch(() => {});
});
