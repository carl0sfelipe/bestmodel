import { expect, type Page } from "@playwright/test";

export const API = "http://localhost:8000";

export const newHandle = () => `e2e-${Math.random().toString(36).slice(2, 12)}`;

export async function addVirtualPasskeyDevice(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

export async function openSignIn(page: Page): Promise<void> {
  await page.goto("/console");
  await page.locator(".desk-head").getByRole("button", { name: "Sign in" }).click();
}

export async function createAccount(page: Page, handle: string): Promise<void> {
  await openSignIn(page);
  await page.getByLabel("handle").fill(handle);
  await page.getByRole("button", { name: "Create account with a passkey" }).click();
  await expectSignedIn(page, handle);
}

/** What the API says about the stored token. Only the handle leaves the page. */
export const sessionHandle = (page: Page): Promise<string | null> =>
  page.evaluate(async (api) => {
    const token = window.localStorage.getItem("bm_token");
    if (!token) return null;
    const res = await fetch(`${api}/v1/auth/session`, { headers: { Authorization: `Bearer ${token}` } });
    return res.ok ? (await res.json()).handle : `HTTP ${res.status}`;
  }, API);

export async function expectSignedIn(page: Page, handle: string): Promise<void> {
  // The banner is where the console explains a refusal; show it in the failure.
  const title = page.getByRole("heading", { level: 1, name: `@${handle}` });
  const refusal = page.locator(".banner[role=status]");
  await expect(title.or(refusal)).toBeVisible();
  if (await refusal.isVisible()) throw new Error(`the console refused the sign-in: ${await refusal.innerText()}`);
  expect(await sessionHandle(page), "the API must recognise the stored session").toBe(handle);
}

export async function expectSignedOut(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "The console" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  expect(await sessionHandle(page), "no session may remain in the browser").toBeNull();
}

export async function signOutAndReload(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expectSignedOut(page);
  await page.reload();
  await expectSignedOut(page);
}
