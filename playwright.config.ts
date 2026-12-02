import { defineConfig } from "@playwright/test";

const outputDir = process.env.BACKLOGGED_E2E_OUTPUT ??= `./data/playwright-${process.pid}`;

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir,
  globalSetup: "./tests/e2e/build.ts",
  fullyParallel: true,
  workers: 2,
  use: {
    browserName: "chromium",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
    trace: "retain-on-failure",
  },
});
