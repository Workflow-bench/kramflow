import { defineConfig } from "@playwright/test";
import { assertLocalTarget } from "./scripts/ci/target-guard.mjs";

// Refuse to start the app or the tests unless the target is the throwaway local stack (e2e/README.md). This runs before
// the dev server boots, so a hosted .env.local can never be picked up.
assertLocalTarget(process.env);

const PORT = 3310;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Same override the mounted suites honour, for machines without the matching Playwright browser download.
    launchOptions: process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : {},
    // Traces record typed passwords and session cookies, so none are written.
    trace: "off",
  },
  webServer: {
    command: `npm run dev -- --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    // Never attach to an already running server: it could be pointed at another database.
    reuseExistingServer: false,
    timeout: 180_000,
    // Defined-but-empty values win over .env.local, so no provider is reachable from the test server.
    env: { RESEND_API_KEY: "", RESEND_FROM_EMAIL: "", ANTHROPIC_API_KEY: "", KRAMFLOW_FRESHNESS_SECRET: "", KRAMFLOW_FRESHNESS_SECRET_PREVIOUS: "" },
  },
});
