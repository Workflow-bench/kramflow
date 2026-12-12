import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_LABEL, describeVariance, varianceWord } from "@/lib/time-language";

// Structural audits added in the remaining-local pass (KF-281, KF-283). They keep rules from eroding; they do not replace looking at screens or testing with people.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (d: string): string[] => readdirSync(join(root, d)).flatMap((n) => { const p = `${d}/${n}`; return statSync(join(root, p)).isDirectory() ? walk(p) : [p]; });
const src = [...walk("app"), ...walk("components")].filter((p) => /\.tsx$/.test(p));

describe("timing typography (KF-281)", () => {
  it("every screen that formats a time or duration uses stable-width numbers", () => {
    const users = src.filter((p) => /\b(formatMinutes|formatClockTime|formatTimer|formatCountdown|formatDuration|formatElapsed)\(/.test(read(p)));
    expect(users.length).toBeGreaterThan(4);
    for (const f of users) expect(/tabular-nums|\btnum\b/.test(read(f)), `${f} formats a time without tabular-nums`).toBe(true);
  });
  it("elapsed, remaining, wall time and the basis of a time are named in words, and a variance always carries a sign word and a unit", () => {
    expect(Object.keys(BASELINE_LABEL).sort()).toEqual(["actual", "issued", "planned", "predicted"]);
    for (const k of ["clock", "schedule", "duration"] as const) expect(varianceWord(5, k)).toMatch(/[a-z]/i);
    expect(describeVariance(5, "schedule")).toMatch(/^\+5m \w+/);
    expect(describeVariance(-5, "schedule")).toMatch(/^[-−]5m \w+/);
  });
});

describe("gesture alternatives (KF-283)", () => {
  // Every file that reacts to a pointer gesture (drag, resize) must be registered with the keyboard or button alternative that is present in that file. A new gesture without
  // an entry fails here, so it cannot arrive without one.
  const GESTURES: Record<string, string[]> = {
    "components/operator/operator-columns.tsx": ["onKeyDown={onDividerKeyDown(1)}", "role"], // column dividers resize with the arrow keys (handler in lib/use-operator-column-layout.ts, checked below)
    "app/e/[eventId]/operator/cue-sheet/page.tsx": ["KeyboardSensor", "Move up"], // cue reorder: keyboard drag and Move up / Move down
  };
  const found = src.filter((p) => /onPointerDown=|draggable\b|onDragStart|useSensor\(PointerSensor/.test(read(p))).sort();
  it("every gesture file is registered", () => { expect(found).toEqual(Object.keys(GESTURES).sort()); });
  for (const [file, needles] of Object.entries(GESTURES)) it(`${file} has its alternative`, () => { for (const n of needles) expect(read(file), n).toContain(n); });
  it("the column divider handler really handles the arrow keys, Home and End", () => { const l = read("lib/use-operator-column-layout.ts"); for (const k of ["ArrowLeft", "ArrowRight", "Home", "End"]) expect(l).toContain(`"${k}"`); });
  it("a hover-only reveal also opens on keyboard focus", () => {
    const t = read("components/ui/tooltip.tsx");
    expect(t).toContain("onMouseEnter");
    expect(t).toContain("onFocus");
    expect(t).toContain("aria-describedby");
  });
  it("the new write screens never rely on colour alone: every status colour class sits beside words in the same line", () => {
    for (const f of ["components/records/records-view.tsx", "components/forms/connections-panel.tsx", "components/insight/operational-reports.tsx", "components/insight/brief-view.tsx", "components/forms/form-fields-panel.tsx"]) {
      for (const line of read(f).split("\n")) if (/text-status-(red|green|orange)/.test(line)) expect(/[A-Za-z]{4,}/.test(line.replace(/className="[^"]*"/g, "")), `${f}: ${line.trim().slice(0, 80)}`).toBe(true);
    }
  });
});
