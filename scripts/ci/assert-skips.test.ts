import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "assert-skips.mjs");
const FOUR: [string, string][] = [
  ["qa/nav/devctl.mounted.test.ts", "screenshots (synthetic, no real code) captures the ready page, the unknown run, the first-read error, a held code and a narrow viewport"],
  ["qa/nav/extapi.mounted.test.ts", "screenshots (secrets masked or absent) captures the page at 1280 and 390, the confirmation and the MASKED reveal"],
  ["qa/nav/extapi-r1.mounted.test.ts", "R1 screenshots (no key is drawn) captures the corrected refusal note and the surviving newer draft"],
  ["qa/nav/extapi-r2.mounted.test.ts", "R2 screenshots (masked, synthetic) captures the active reveal with a pending key waiting"],
];
function run(cases: [string, string, string][]) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "skips-")));
  const file = path.join(dir, "r.json");
  writeFileSync(file, JSON.stringify({ numTotalTests: cases.length, numPassedTests: cases.filter((c) => c[2] === "passed").length, numFailedTests: 0, testResults: cases.map(([name, fullName, status]) => ({ name: path.join(dir, name), assertionResults: [{ fullName, status }] })) }));
  const r = spawnSync(process.execPath, [script, "r.json"], { cwd: dir, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr };
}
const four = FOUR.map(([f, n]) => [f, n, "skipped"] as [string, string, string]);
const ok: [string, string, string] = ["qa/a.test.ts", "a passes", "passed"];

describe("skip gate", () => {
  it("passes with exactly the four screenshot cases skipped", () => {
    expect(run([ok, ...four]).status).toBe(0);
  });
  it("passes when none is skipped", () => {
    expect(run([ok]).status).toBe(0);
  });
  it("fails on a skip in another file", () => {
    expect(run([...four, ["qa/a.test.ts", "a is skipped", "skipped"]]).status).toBe(1);
  });
  it("fails on a different skipped test in an allowed file", () => {
    const r = run([["qa/nav/devctl.mounted.test.ts", "keyboard: the kill is reachable", "skipped"]]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("UNEXPECTED");
  });
  it("fails on pending and todo too, and on an empty report", () => {
    expect(run([["qa/a.test.ts", "later", "todo"]]).status).toBe(1);
    expect(run([["qa/a.test.ts", "waiting", "pending"]]).status).toBe(1);
    expect(run([]).status).toBe(1);
  });
});
