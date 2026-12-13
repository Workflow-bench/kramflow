import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./qa/require-browser.ts"],
    // Mounted suites render the platform's system font unless QA_FONT picks one (qa/fonts/README.md).
    setupFiles: process.env.QA_FONT ? ["./qa/fonts/font-setup.ts"] : [],
    include: ["**/*.test.ts"],
    exclude: ["node_modules", "e2e/**"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      "server-only": path.resolve(__dirname, "lib/test/server-only-stub.ts"),
    },
  },
});
