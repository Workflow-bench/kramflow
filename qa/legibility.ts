// Containment alone does not make text usable. These read the laid-out line boxes: a word, or a countdown figure, drawn on two
// lines is broken even when nothing leaves its box.
import type { Page } from "playwright-core";

/** Words of up to 16 characters that are drawn on more than one line. Long synthetic fixture strings are not words. */
export const brokenWords = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement!;
    if (el.closest(".sr-only,[aria-hidden=true],script,style,option")) continue;
    for (const m of (n.textContent ?? "").matchAll(/[^\s\-\u2013\u2014/]+/g)) {
      if (m[0].length < 2 || m[0].length > 16 || /(.)\1{3}/.test(m[0])) continue;
      const range = document.createRange();
      range.setStart(n, m.index!);
      range.setEnd(n, m.index! + m[0].length);
      const tops = [...range.getClientRects()].filter((r) => r.width > 0.5).map((r) => r.top);
      if (tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 4) found.push(m[0]);
    }
  }
  return found;
});

<<<<<<< HEAD
=======
/** Which of the named words are drawn on more than one line. */
export const splitOf = async (page: Page, words: string[]) => (await brokenWords(page)).filter((w) => words.includes(w));

>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346
/** The large countdown figures on the page, and every way one is split or cut. */
export const countdownState = (page: Page) => page.evaluate(() => {
  const figures = [...document.querySelectorAll<HTMLElement>("p")].filter((p) => /^\s*\+?(\d+d\s*)?\d{1,4}(:\d\d)+\s*$/.test(p.textContent ?? "") && p.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(p).fontSize) >= 40);
  const problems: string[] = [];
  const vw = document.documentElement.clientWidth;
  for (const p of figures) {
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let text = "";
    const nodes: { node: Node; from: number }[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ node: n, from: text.length }); text += n.textContent; }
    const at = (i: number) => { const x = [...nodes].reverse().find((c) => c.from <= i)!; return [x.node, i - x.from] as const; };
    // A figure is a run without spaces, or one rendered block; either must sit on a single line.
    const blocks = p.children.length ? [...p.children].map((c) => c.textContent ?? "") : text.trim().split(/\s+/);
    let cursor = 0;
    for (const block of blocks) {
      const start = text.indexOf(block, cursor);
      cursor = start + block.length;
      const range = document.createRange();
      range.setStart(...at(start));
      range.setEnd(...at(start + block.length - 1));
      range.setEnd(range.endContainer, range.endOffset + 1);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
      if (Math.max(...rects.map((r) => r.top)) - Math.min(...rects.map((r) => r.top)) > 4) problems.push(`split ${block}`);
      for (const r of rects) {
        if (r.left < -0.5 || r.right > vw + 0.5) problems.push(`outside the window ${block} [${Math.round(r.left)},${Math.round(r.right)}] of ${vw}`);
        for (let box: HTMLElement | null = p.parentElement; box && box !== document.body; box = box.parentElement) {
          if (getComputedStyle(box).overflowX === "visible") continue;
          const b = box.getBoundingClientRect();
          if (r.left < b.left - 0.5 || r.right > b.right + 0.5) problems.push(`cut ${block} by a ${Math.round(b.width)}px column`);
        }
      }
    }
  }
  if (document.documentElement.scrollWidth > vw) problems.push(`page scrolls sideways ${document.documentElement.scrollWidth}>${vw}`);
  return { figures: figures.map((p) => ({ text: p.textContent!.trim(), size: parseFloat(getComputedStyle(p).fontSize) })), problems: [...new Set(problems)] };
});
