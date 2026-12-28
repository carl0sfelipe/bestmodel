import assert from "node:assert/strict";
import { test } from "node:test";
import type { Catalog } from "./catalog.ts";
import { compare, modelMatches, ratioLabel, rigMatch } from "./compare.ts";

const catalog: Catalog = {
  models: [{ id: "model-qwen3-8b", release_name: "Qwen3-8B" }],
  gpus: [{ id: "gpu-rtx-3090", marketing_name: "NVIDIA GeForce RTX 3090", vram_mib: 24576 }],
  quants: [{ id: "q-gguf-q4-k-m", display_name: "GGUF Q4_K_M", weight_bits: 4.5 }],
  runtimes: [],
};

test("model slugs match the release plus packaging words, not distills", () => {
  assert.equal(modelMatches("Qwen3-8B", { slug: "qwen-qwen3-8b", hfId: "Qwen/Qwen3-8B" }), true);
  assert.equal(modelMatches("Qwen3-8B", { slug: "qwen-qwen3-8b-gguf", hfId: "Qwen/Qwen3-8B-GGUF" }), true);
  assert.equal(modelMatches("Qwen3-8B", { slug: "x", hfId: "lmstudio-community/DeepSeek-R1-0528-Qwen3-8B-GGUF" }), false);
  assert.equal(modelMatches("Qwen3-8B", { slug: "x", hfId: "Qwen/Qwen3-8B-Base-Extra" }), false);
});

test("rigs match exactly at the card's memory, multi-card as similar", () => {
  assert.equal(rigMatch("gpu-rtx-3090", 24576, "rtx-3090-24gb"), "exact");
  assert.equal(rigMatch("gpu-rtx-3090", 24576, "rtx-3090-24gb-x2"), "similar");
  assert.equal(rigMatch("gpu-rtx-3090", 24576, "rtx-3090-ti-24gb"), "similar");
  assert.equal(rigMatch("gpu-rtx-3090", 24576, "rtx-4090-24gb"), null);
});

test("compare finds the site's median for the same rig and bits", () => {
  const result = compare(
    {
      cell_id: "a",
      source_url: "https://example.org/p",
      gpu_model_id: "gpu-rtx-3090",
      model_release_id: "model-qwen3-8b",
      metric: "decode_tok_s",
      value: 300,
      unit: "tok/s",
      quantization_profile_id: "q-gguf-q4-k-m",
    },
    catalog,
    [
      { rigKey: "rtx-3090-24gb", modelSlug: "qwen-qwen3-8b-gguf", bits: 4, n: 12, tokSOutMedian: 100 },
      { rigKey: "rtx-3090-24gb-x2", modelSlug: "qwen-qwen3-8b-gguf", bits: 4, n: 3, tokSOutMedian: 120 },
      { rigKey: "rtx-4090-24gb", modelSlug: "qwen-qwen3-8b-gguf", bits: 4, n: 9, tokSOutMedian: 140 },
    ],
    [{ slug: "qwen-qwen3-8b-gguf", hfId: "Qwen/Qwen3-8B-GGUF" }],
    [{ id: "c1", model_release_id: "model-qwen3-8b", gpu_model_id: "gpu-rtx-3090", source_url: "https://example.org/p" }],
  );
  assert.equal(result.pool.length, 2);
  assert.equal(result.poolMedian, 100);
  assert.equal(result.ratio, 3);
  assert.equal(result.sameSource.length, 1);
  assert.deepEqual(ratioLabel(result.ratio), { text: "3.0× acima da mediana do site", tone: "bad" });
  assert.deepEqual(ratioLabel(1.2), { text: "perto da mediana do site", tone: "ok" });
});
