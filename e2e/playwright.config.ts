import { defineConfig } from "@playwright/test";

// The local stack only: these tests create accounts and tokens. The addresses
// are fixed on purpose, so no variable can point them at production.
export default defineConfig({
  testDir: "./tests",
  workers: 2,
  retries: process.env.E2E_RETRIES ? Number(process.env.E2E_RETRIES) : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: "results.json" }]],
  use: {
    baseURL: "http://localhost:3000",
    // Any of these could store a session token.
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  webServer: [
    { command: "node fake-provider.mjs", url: "http://127.0.0.1:4010/calls", reuseExistingServer: false },
    {
      command: "uv run python e2e/serve_api.py",
      cwd: "..",
      url: "http://localhost:8000/v1/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npx next start -p 3000",
      cwd: "../apps/web-next",
      url: "http://localhost:3000/robots.txt",
      reuseExistingServer: false,
    },
  ],
});
