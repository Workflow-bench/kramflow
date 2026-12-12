// Fails CI if any test other than the known screenshot-only gates was skipped, so a missing browser or tool cannot pass quietly.
import { readFileSync } from "node:fs";

const ALLOWED_FILES = ["qa/nav/devctl.mounted.test.ts", "qa/nav/extapi.mounted.test.ts", "qa/nav/extapi-r1.mounted.test.ts", "qa/nav/extapi-r2.mounted.test.ts"];
const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const skipped = report.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status !== "passed" && a.status !== "failed").map((a) => ({ file: f.name.replace(`${process.cwd()}/`, ""), name: a.fullName })));
const perFile = {};
for (const s of skipped) perFile[s.file] = (perFile[s.file] ?? 0) + 1;
const unexpected = skipped.filter((s) => !ALLOWED_FILES.includes(s.file) || perFile[s.file] > 1);
console.log(`[assert-skips] total=${report.numTotalTests} passed=${report.numPassedTests} failed=${report.numFailedTests} skipped=${skipped.length}`);
for (const s of skipped) console.log(`  skipped: ${s.file} :: ${s.name}`);
if (unexpected.length) {
  console.error(`[assert-skips] ${unexpected.length} unexpected skip(s)`);
  process.exit(1);
}
