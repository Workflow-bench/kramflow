// Fails CI unless every test that did not run is one of exactly four screenshot-only cases, so a missing browser or tool, or
// a newly skipped test (even in the same files), cannot pass quietly. Usage: node assert-skips.mjs <vitest json report>
import { readFileSync } from "node:fs";

const ALLOWED = new Set([
  "qa/nav/devctl.mounted.test.ts :: screenshots (synthetic, no real code) captures the ready page, the unknown run, the first-read error, a held code and a narrow viewport",
  "qa/nav/extapi.mounted.test.ts :: screenshots (secrets masked or absent) captures the page at 1280 and 390, the confirmation and the MASKED reveal",
  "qa/nav/extapi-r1.mounted.test.ts :: R1 screenshots (no key is drawn) captures the corrected refusal note and the surviving newer draft",
  "qa/nav/extapi-r2.mounted.test.ts :: R2 screenshots (masked, synthetic) captures the active reveal with a pending key waiting",
]);

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (!report.numTotalTests) {
  console.error("[assert-skips] the report contains no tests");
  process.exit(1);
}
const root = `${process.cwd()}/`;
const notRun = report.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status !== "passed" && a.status !== "failed").map((a) => `${f.name.replace(root, "")} :: ${a.fullName}`));
const unexpected = notRun.filter((id) => !ALLOWED.has(id));
console.log(`[assert-skips] total=${report.numTotalTests} passed=${report.numPassedTests} failed=${report.numFailedTests} skipped=${notRun.length} unexpected=${unexpected.length}`);
for (const id of notRun) console.log(`  ${ALLOWED.has(id) ? "expected" : "UNEXPECTED"}: ${id}`);
if (unexpected.length) process.exit(1);
