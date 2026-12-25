import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, expectSignedIn, openSignIn, signOutAndReload } from "./session";

const PROVIDERS = [
  { id: "github", button: "GitHub", handle: "octo-e2e" },
  { id: "huggingface", button: "Hugging Face", handle: "hugs-e2e" },
];
const CONSOLE = "http://localhost:3000/console";

const begin = (request: APIRequestContext, provider: string, redirect: string) =>
  request.get(`${API}/v1/auth/oauth/${provider}/begin`, { params: { redirect_uri: redirect }, maxRedirects: 0 });

const signedState = async (request: APIRequestContext, provider: string) => {
  const response = await begin(request, provider, CONSOLE);
  expect(response.status()).toBe(307);
  return new URL(response.headers().location).searchParams.get("state") ?? "";
};

for (const { id, button, handle } of PROVIDERS) {
  test(`${id}: goes to the provider, comes back signed in, signs out`, async ({ page }) => {
    // Twice: the second visit must land on the same account, not a new one.
    for (let visit = 0; visit < 2; visit += 1) {
      await openSignIn(page);
      await page.getByRole("button", { name: button }).click();
      await expect(page.getByRole("heading", { name: `Fake ${id}` })).toBeVisible();
      await page.getByRole("link", { name: "Authorize" }).click();
      await expectSignedIn(page, handle);
      const landed = new URL(page.url());
      expect(landed.origin + landed.pathname).toBe(CONSOLE);
      expect(landed.hash === "", "the token must leave the address bar").toBe(true);
      await signOutAndReload(page);
    }
  });

  test(`${id}: an invalid state is refused`, async ({ request }) => {
    const other = id === "github" ? "huggingface" : "github";
    const valid = await signedState(request, id);
    const states = {
      garbage: "garbage",
      tampered: valid.slice(0, -1) + (valid.endsWith("0") ? "1" : "0"),
      "from the other provider": await signedState(request, other),
    };
    for (const [label, state] of Object.entries(states)) {
      const response = await request.get(`${API}/v1/auth/oauth/${id}/callback`, {
        params: { code: "any-code", state },
        maxRedirects: 0,
      });
      expect(response.status(), label).toBe(303);
      const fragment = new URLSearchParams(new URL(response.headers().location).hash.slice(1));
      expect(fragment.get("auth_error"), label).toBe("unknown or expired oauth state");
      expect(fragment.has("auth_token"), `${label}: no session may be issued`).toBe(false);
    }
  });

  test(`${id}: a redirect_uri outside the list is refused`, async ({ request }) => {
    for (const target of ["https://evil.example/console", "https://www.bestmodel.run.evil.example/console", `${CONSOLE}/../x`]) {
      const response = await begin(request, id, target);
      expect(response.status(), target).toBe(400);
      expect(response.headers().location, target).toBeUndefined();
    }
  });
}
