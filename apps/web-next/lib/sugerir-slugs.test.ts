import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exactSuffixMatches, sugerirSlugs } from "./sugerir-slugs.ts";

const models = (
  JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../public/data/derived/models.json"), "utf8"),
  ) as { models: { slug: string }[] }
).models;
const slugs = models.map((model) => model.slug);

// The exact lists are asserted on a fixed catalog: the pool is refreshed every
// week, and a new upload with the same suffix is not a regression.
const fixed = [
  "google-gemma-4-12b-it",
  "unsloth-gemma-4-12b-it-gguf",
  "google-gemma-4-27b-it",
  "qwen-qwen3-8-27b",
  "unsloth-qwen3-8-27b-gguf",
  "jackrong-qwen3-8-27b-mtp-gguf",
  "qwen-qwen3-6-27b",
];

const cases = [
  ["gemma-4-12b-it", "google-gemma-4-12b-it"],
  ["qwen3-8-27b", "qwen-qwen3-8-27b"],
] as const;

describe("sugerirSlugs", () => {
  for (const [query, expected] of cases) {
    test(`${query} → ${expected} (fixed catalog)`, () => {
      const suggestions = sugerirSlugs(query, fixed);
      assert.equal(suggestions.length, 5);
      assert.equal(suggestions[0], expected);
      assert.deepEqual(exactSuffixMatches(query, fixed), [expected]);
    });

    test(`${query} → ${expected} (live snapshot)`, () => {
      const suggestions = sugerirSlugs(query, slugs);
      const exact = exactSuffixMatches(query, slugs);
      assert.equal(suggestions.length, 5);
      assert.equal(suggestions[0], expected);
      assert.ok(exact.includes(expected));
      // every exact match outranks every loose one
      assert.deepEqual(new Set(suggestions.slice(0, exact.length)), new Set(exact.slice(0, 5)));
    });
  }
});
