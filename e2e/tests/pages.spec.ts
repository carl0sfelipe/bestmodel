import { expect, test } from "@playwright/test";
import { redact } from "../redact.mjs";

const PAGES = ["/", "/search", "/hardware", "/wall", "/claims", "/console", "/blog", "/planejar"];
const SCREENS = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } };

for (const [screen, viewport] of Object.entries(SCREENS)) {
  for (const path of PAGES) {
    test(`page ${path} on ${screen}`, async ({ page }) => {
      const problems: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") problems.push(redact(message.text()));
      });
      page.on("pageerror", (error) => problems.push(redact(error.message)));
      // Reads only, wherever this runs.
      await page.route("**/*", (route) => {
        const method = route.request().method();
        if (["GET", "HEAD", "OPTIONS"].includes(method)) return route.continue();
        problems.push(`the page tried to write: ${method}`);
        return route.abort();
      });
      await page.setViewportSize(viewport);
      const response = await page.goto(path, { waitUntil: "networkidle" });
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      // globals.css clips the sideways overflow, which hides the scrollbar and cuts
      // the content instead. Lift the clip, or a page that is too wide would pass.
      const extra = await page.evaluate(() => {
        for (const element of [document.documentElement, document.body]) {
          element.style.setProperty("overflow-x", "visible", "important");
        }
        return document.documentElement.scrollWidth - document.documentElement.clientWidth;
      });
      expect(extra, "pixels wider than the screen").toBeLessThanOrEqual(0);
      expect(problems).toEqual([]);
    });
  }
}
