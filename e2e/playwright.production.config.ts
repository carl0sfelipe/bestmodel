import { defineConfig } from "@playwright/test";

// Production, read only: just the page tests, which abort any request that is
// not a read. The specs that create accounts are not reachable from here.
export default defineConfig({
  testDir: "./tests",
  testMatch: "pages.spec.ts",
  workers: 2,
  retries: 1,
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: "https://www.bestmodel.run", trace: "off", screenshot: "off", video: "off" },
});
