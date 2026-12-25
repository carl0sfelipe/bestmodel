import { expect, test } from "@playwright/test";
import {
  addVirtualPasskeyDevice, createAccount, expectSignedIn, expectSignedOut, newHandle, openSignIn, signOutAndReload,
} from "./session";

test("passkey: create account, sign in, sign out and stay signed out", async ({ page }) => {
  const handle = newHandle();
  await addVirtualPasskeyDevice(page);
  await createAccount(page, handle);
  await page.reload();
  await expectSignedIn(page, handle);
  await signOutAndReload(page);

  await openSignIn(page);
  await page.getByLabel("handle").fill(handle);
  await page.locator(".desk-actions").getByRole("button", { name: "Sign in" }).click();
  await expectSignedIn(page, handle);
  await signOutAndReload(page);
});

test("passkey: a forged signature is refused", async ({ page }) => {
  const handle = newHandle();
  await addVirtualPasskeyDevice(page);
  await createAccount(page, handle);
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.route("**/v1/auth/passkey/login/verify", async (route) => {
    const body = route.request().postDataJSON();
    const signature = Buffer.from(body.credential.response.signature, "base64url");
    signature[signature.length - 1] ^= 1;
    body.credential.response.signature = signature.toString("base64url");
    await route.continue({ postData: JSON.stringify(body) });
  });
  await openSignIn(page);
  await page.getByLabel("handle").fill(handle);
  const answer = page.waitForResponse("**/v1/auth/passkey/login/verify");
  await page.locator(".desk-actions").getByRole("button", { name: "Sign in" }).click();
  expect((await answer).status()).toBe(400);
  await page.reload();
  await expectSignedOut(page);
});
