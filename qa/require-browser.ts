// With QA_REQUIRE_BROWSER=1 (CI) the mounted browser suites must really run: fail the whole run up front if Chromium cannot
// launch, instead of letting each suite skip itself.
import { chromium } from "playwright-core";

export default async function requireBrowser() {
  if (process.env.QA_REQUIRE_BROWSER !== "1") return;
  const browser = await chromium.launch(process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : undefined);
  await browser.close();
}
