import { defineConfig } from "@playwright/test";

const ARTIFACTS = process.env.ARTIFACTS_DIR ?? "artifacts";

export default defineConfig({
  testDir: "tests",
  outputDir: `${ARTIFACTS}/test-results`,
  reporter: [["list"], ["json", { outputFile: `${ARTIFACTS}/results.json` }]],
  use: {
    baseURL: "http://localhost:4000",
    actionTimeout: 5000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    { command: "node app/rate-service.ts", port: 4001, reuseExistingServer: false },
    {
      command: "node app/server.ts",
      port: 4000,
      reuseExistingServer: false,
      env: { LOG_FILE: `${ARTIFACTS}/app.log`, ...(process.env.RATE_URL ? { RATE_URL: process.env.RATE_URL } : {}) },
    },
  ],
});
