import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "require-jobs.mjs");
const NAMES = ["browser (fallback)", "browser (inter)"];
function run(rows: [string, string][], names: string[] = NAMES) {
  const dir = mkdtempSync(path.join(tmpdir(), "reqjobs-"));
  const file = path.join(dir, "jobs.tsv");
  writeFileSync(file, rows.map(([n, c]) => `${n}\t${c}`).join("\n") + "\n");
  const r = spawnSync(process.execPath, [script, file, ...names], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr };
}
const other: [string, string] = ["unit-e2e", "success"];

describe("both font legs are required by name", () => {
  it("passes when both legs succeeded", () => {
    expect(run([other, ["browser (fallback)", "success"], ["browser (inter)", "success"]]).status).toBe(0);
  });
  for (const bad of ["failure", "cancelled", "skipped", "none", "timed_out", "neutral"]) {
    it(`fails when the Inter leg concluded "${bad}"`, () => {
      const r = run([other, ["browser (fallback)", "success"], ["browser (inter)", bad]]);
      expect(r.status).toBe(1);
      expect(r.out).toContain('"browser (inter)"');
    });
    it(`fails when the fallback leg concluded "${bad}"`, () => {
      expect(run([other, ["browser (fallback)", bad], ["browser (inter)", "success"]]).status).toBe(1);
    });
  }
  it("fails when a leg is missing (dropped from the matrix or renamed)", () => {
    const r = run([other, ["browser (fallback)", "success"]]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("found 0");
    expect(run([other, ["browser (fallback)", "success"], ["browser (arial)", "success"]]).status).toBe(1);
  });
  it("fails when a name appears twice, even if both succeeded", () => {
    expect(run([["browser (fallback)", "success"], ["browser (fallback)", "success"], ["browser (inter)", "success"]]).status).toBe(1);
  });
  it("fails when there are no jobs at all, and on bad usage", () => {
    expect(run([]).status).toBe(1);
    expect(run([other], []).status).toBe(2);
  });
  it("is not fooled by another job's success", () => {
    expect(run([["browser (fallback)", "success"], ["browser (inter)", "failure"], ["ci", "success"]]).status).toBe(1);
  });
});
