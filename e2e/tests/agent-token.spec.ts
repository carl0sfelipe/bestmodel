import { expect, test } from "@playwright/test";
import { addVirtualPasskeyDevice, API, createAccount, newHandle } from "./session";

test("agent token: create, use, list and revoke", async ({ page, request }) => {
  const handle = newHandle();
  await addVirtualPasskeyDevice(page);
  await createAccount(page, handle);
  const session = await page.evaluate(() => window.localStorage.getItem("bm_token"));
  const as = (token: string | null) => ({ headers: { Authorization: `Bearer ${token}` } });

  const created = await request.post(`${API}/v1/auth/tokens`, { ...as(session), data: { name: "launch test" } });
  expect(created.status()).toBe(200);
  const { id, token } = await created.json();

  const used = await request.get(`${API}/v1/auth/session`, as(token));
  expect(used.status(), "the new token must work").toBe(200);
  const caller = await used.json();
  expect([caller.handle, caller.token_kind]).toEqual([handle, "agent"]);

  const listed = await (await request.get(`${API}/v1/auth/tokens`, as(session))).text();
  expect(JSON.parse(listed).some((row: { id: string }) => row.id === id), "the list must show it").toBe(true);
  expect(listed.includes(token), "the list must never repeat the secret").toBe(false);

  expect((await request.delete(`${API}/v1/auth/tokens/${id}`, as(session))).status()).toBe(200);
  expect((await request.get(`${API}/v1/auth/session`, as(token))).status(), "a revoked token must stop working").toBe(401);
  const after = await (await request.get(`${API}/v1/auth/tokens`, as(session))).json();
  expect(after.some((row: { id: string }) => row.id === id), "the list must drop it").toBe(false);
  expect((await request.get(`${API}/v1/auth/session`)).status(), "no token, no session").toBe(401);
});
