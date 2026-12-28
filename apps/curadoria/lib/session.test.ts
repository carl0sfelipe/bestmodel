import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedLogins, isAllowed, readSession, signSession } from "./session.ts";

const secret = "x".repeat(40);

test("a signed session reads back until it expires", async () => {
  const exp = Math.floor(Date.now() / 1000) + 60;
  const token = await signSession({ login: "carl0sfelipe", exp }, secret);
  assert.deepEqual(await readSession(token, secret), { login: "carl0sfelipe", exp });
  assert.equal(await readSession(token, secret, (exp + 1) * 1000), null);
});

test("a tampered or foreign token is refused", async () => {
  const exp = Math.floor(Date.now() / 1000) + 60;
  const token = await signSession({ login: "carl0sfelipe", exp }, secret);
  const [, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ login: "someone", exp })).toString("base64url") + "." + signature;
  assert.equal(await readSession(forged, secret), null);
  assert.equal(await readSession(token, "y".repeat(40)), null);
  assert.equal(await readSession(token, "short"), null);
  assert.equal(await readSession(token + ".x", secret), null);
  assert.equal(await readSession(undefined, secret), null);
});

test("an empty allowlist lets nobody in", () => {
  assert.deepEqual(allowedLogins(" Carl0sFelipe , "), ["carl0sfelipe"]);
  assert.equal(isAllowed("carl0sfelipe", "Carl0sFelipe"), true);
  assert.equal(isAllowed("other", "carl0sfelipe"), false);
  assert.equal(isAllowed("carl0sfelipe", ""), false);
  assert.equal(isAllowed("carl0sfelipe", undefined), false);
});

test("signing refuses a weak secret", async () => {
  await assert.rejects(() => signSession({ login: "a", exp: 1 }, "short"));
});
