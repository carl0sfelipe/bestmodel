import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const published = { runs: 100, models: 20, rigs: 5 };

function check(candidate: Record<string, number>) {
  const dir = mkdtempSync(path.join(tmpdir(), "floor-"));
  const files = [published, candidate].map((totals, i) => {
    const file = path.join(dir, `${i}.json`);
    writeFileSync(file, JSON.stringify({ totals }));
    return file;
  });
  return spawnSync("node", ["scripts/check-floor.mjs", ...files], { encoding: "utf8" });
}

test("the same or higher totals pass", () => {
  assert.equal(check(published).status, 0);
  assert.equal(check({ runs: 101, models: 21, rigs: 6 }).status, 0);
});

for (const key of ["runs", "models", "rigs"] as const) {
  test(`one ${key} fewer than published fails and says so`, () => {
    const result = check({ ...published, [key]: published[key] - 1 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${key} fell from ${published[key]} to ${published[key] - 1}`));
  });
}

test("a missing total fails", () => {
  assert.equal(check({ runs: 100, models: 20 }).status, 1);
});
