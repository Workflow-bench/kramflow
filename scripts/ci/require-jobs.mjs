// Fails unless every named job appears exactly once in this run's job list and finished with conclusion "success". Used by the
// aggregate `ci` job so a font leg that failed, was cancelled, was skipped, never started, or is missing from the list
// (renamed, dropped from the matrix) cannot produce a green `ci`. Usage: node require-jobs.mjs <jobs.tsv> <job name>...
// The file has one job per line: name <TAB> conclusion, where a job without a conclusion yet is written "none".
import { readFileSync } from "node:fs";

const [file, ...required] = process.argv.slice(2);
if (!file || required.length === 0) {
  console.error("[require-jobs] usage: require-jobs.mjs <jobs.tsv> <job name>...");
  process.exit(2);
}
const rows = readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => {
  const i = l.lastIndexOf("\t");
  return i < 0 ? { name: l, conclusion: "" } : { name: l.slice(0, i), conclusion: l.slice(i + 1).trim() };
});
let bad = 0;
for (const name of required) {
  const found = rows.filter((r) => r.name === name);
  if (found.length !== 1) {
    console.error(`[require-jobs] FAIL: expected exactly one job named "${name}", found ${found.length}`);
    bad++;
  } else if (found[0].conclusion !== "success") {
    console.error(`[require-jobs] FAIL: "${name}" concluded "${found[0].conclusion}", not success`);
    bad++;
  } else {
    console.log(`[require-jobs] ok: "${name}" success`);
  }
}
process.exit(bad ? 1 : 0);
