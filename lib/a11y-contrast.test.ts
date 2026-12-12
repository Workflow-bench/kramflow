import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// KF-276: contrast of the design tokens, measured from app/globals.css itself (WCAG 2.x relative luminance), so a token
// change that breaks a pair fails here. This covers token pairs, not every rendered pixel: axe-core in the mounted pass
// measures the rendered Run and readiness surfaces, and gradients, images and translucent glass are not covered by either.
const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
const tok = (name: string) => {
  const m = root.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`token ${name} not found`);
  return m[1];
};
const lin = (c: number) => (c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
export const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const TEXT = ["primary", "muted", "muted-2"];
const SURFACES = ["background", "card", "card-hover"];
const STATUS = ["green", "orange", "red", "blue"];

describe("design token contrast (KF-276)", () => {
  it.each(TEXT.flatMap((t) => SURFACES.map((s) => [t, s])))("text %s on %s is at least 4.5:1", (t, s) => {
    expect(ratio(tok(t), tok(s))).toBeGreaterThanOrEqual(4.5);
  });
  it("muted-2 on raised meets 4.5:1 (the surface it was tuned for)", () => {
    expect(ratio(tok("muted-2"), tok("raised"))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(STATUS.flatMap((c) => SURFACES.map((s) => [c, s])))("status %s as text on %s is at least 4.5:1", (c, s) => {
    expect(ratio(tok(c), tok(s))).toBeGreaterThanOrEqual(4.5);
  });
  it("white label on the solid danger fill is at least 4.5:1, and on its hover fill too", () => {
    expect(ratio("#ffffff", tok("danger-solid"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#ffffff", tok("danger-solid-hover"))).toBeGreaterThanOrEqual(4.5);
  });
  it("a form-field edge is at least 3:1 against the background (non-text contrast)", () => {
    expect(ratio(tok("line-field"), tok("background"))).toBeGreaterThanOrEqual(3);
  });
  it("the quiet divider is NOT relied on as a control boundary: it is below 3:1", () => {
    expect(ratio(tok("line"), tok("background"))).toBeLessThan(3);
  });
  it("green and orange are close in luminance, so state must also be carried by words or icons (never colour alone)", () => {
    // A documented limit, not a pass: the product relies on text labels for state (see lib/shell-audit.test.ts and the mounted axe pass).
    expect(ratio(tok("green"), tok("orange"))).toBeLessThan(1.6);
  });
});
