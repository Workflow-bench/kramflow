// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { type Browser } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 120_000 });
// KF-091: a REAL long multi-page PDF made by Chromium from the real print page, then inspected with pdfinfo/pdftotext. Not a CSS/source assertion. Needs Chromium and poppler's pdftotext;
// without either the test skips loudly.
const OUT = process.env.R2_PDF_DIR ?? "";
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
const tool = (bin: string) => { try { execFileSync("which", [bin]); return true; } catch { return false; } };
beforeAll(async () => {
  prepared = await prepare(path.join(__dirname, "entry-print.tsx"), path.join(__dirname, "print-fixture.ts"));
  browser = prepared.browser; skipReason = prepared.skipReason ?? (tool("pdftotext") && tool("pdfinfo") ? null : "poppler (pdftotext/pdfinfo) is not installed");
}, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const CONTACT = "+1 555 0142 SECRET-CONTACT";

describe("KF-091 long-document pagination in real Chromium", () => {
  it("120+90 cues: many pages, repeated headings with the show name, whole cues, no orphaned section labels, nothing clipped, no contact, provenance and freshness stated", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await browser!.newPage({ viewport: { width: 900, height: 1200 } });
    await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent("{}")}`);
    await page.getByText("KF-091 Test Event").first().waitFor();
    await page.locator('[data-freshness="ready"]').waitFor();
    await page.emulateMedia({ media: "print" });
    const dir = OUT || path.join(prepared.dir, "pdf");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "kf-091-long-cue-sheet.pdf");
    await page.pdf({ path: file, format: "Letter", printBackground: true, margin: { top: "0.5in", bottom: "0.5in", left: "0.5in", right: "0.5in" } });
    expect(existsSync(file)).toBe(true);
    const pages = Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [file]).toString())![1]);
    expect(pages).toBeGreaterThanOrEqual(8);
    const text = (n: number) => execFileSync("pdftotext", ["-f", String(n), "-l", String(n), "-layout", file, "-"]).toString();
    const all = Array.from({ length: pages }, (_, i) => text(i + 1));
    const squash = (s: string) => s.replace(/\s+/g, "");

    // Show 2 starts on a new page, and no page mixes the two shows' cue rows.
    const firstS2 = all.findIndex((t) => /S2 Cue 001/.test(t));
    expect(firstS2).toBeGreaterThan(0);
    expect(all[firstS2]).not.toMatch(/S1 Cue \d{3}/);
    // Every page repeats the column headings, and each continuation page says which show it belongs to.
    for (let i = 0; i < pages; i++) expect(all[i], `page ${i + 1} column heading`).toMatch(/#\s+Start\s+Item\s+Presenter\s+Duration/);
    for (let i = 1; i < pages; i++) expect(all[i], `page ${i + 1} show name`).toMatch(i < firstS2 ? /Day 1 • Morning/ : /Day 2 • Evening/);
    // Each cue is whole on ONE page: its first and last markers are on the same page, and it appears exactly once.
    for (const [show, count] of [["S1", 120], ["S2", 90]] as const) for (let n = 1; n <= count; n++) {
      const start = `${show} Cue ${String(n).padStart(3, "0")}`;
      const where = all.map((t, i) => (t.includes(start) ? i : -1)).filter((i) => i >= 0);
      expect(where, start).toHaveLength(1);
      expect(squash(all[where[0]]), `${start} end marker on the same page`).toContain(`END${n}`);
    }
    // Section labels are never alone at the bottom of a page: the next non-empty line after one is a cue row on the same page.
    for (const t of all) {
      const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
      lines.forEach((l, i) => { if (/^SECTION \d+/.test(l) && !lines.slice(i + 1).some((x) => /^\d+\s+\d{2}:\d{2}/.test(x) || /Cue \d{3}/.test(x))) throw new Error(`orphaned section label: ${l.slice(0, 40)}`); });
    }
    // Long unbroken URLs wrap, they are not clipped: every URL is present in full once whitespace from wrapping is removed.
    const url = "https://example.test/" + "very-long-unbroken-path-segment-".repeat(5) + "end-marker";
    const raw = Array.from({ length: pages }, (_, i) => execFileSync("pdftotext", ["-f", String(i + 1), "-l", String(i + 1), "-raw", file, "-"]).toString());
    expect(raw.reduce((c, t) => c + (squash(t).split(squash(url)).length - 1), 0)).toBe(8 + 6); // cues 15,30,..,120 of S1 (8) and 15..90 of S2 (6)
    // Role scoping: a presenter contact in the data is never printed.
    expect(all.join("\n")).not.toContain("SECRET-CONTACT");
    expect(all.join("\n")).not.toContain(CONTACT);
    // Provenance and freshness limits are on paper.
    expect(all[0]).toMatch(/Cue sheet · printed/);
    expect(squash(all[0])).toContain(squash("Times are the planned schedule, not what actually ran."));
    expect(squash(all[0])).toContain(squash("version 7 was the latest issued"));
    expect(squash(all[0])).toContain(squash("Scanning needs a connection"));
    // Keep the raster of the first and a middle page for the evidence folder.
    if (OUT) { execFileSync("pdftoppm", ["-r", "60", "-png", "-f", "1", "-l", "1", file, path.join(dir, "kf-091-page")]); execFileSync("pdftoppm", ["-r", "60", "-png", "-f", String(firstS2 + 1), "-l", String(firstS2 + 1), file, path.join(dir, "kf-091-page-show2")]); }
    await page.close();
  });
});
