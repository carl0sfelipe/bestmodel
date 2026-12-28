// lib/compare.ts — what the site already shows for a staged cell.
//
// The pool snapshot (apps/web-next/public/data/derived/pool.json) keys cells
// by rig ("rtx-3090-24gb", "rtx-3090-24gb-x2") and by a slug of the Hugging
// Face repo ("qwen-qwen3-8b-gguf"); the claims API uses catalog ids
// ("gpu-rtx-3090", "model-qwen3-8b"). This file bridges the two with plain
// string rules. It is a hint for a human, so it errs on showing "similar".

import type { Catalog } from "./catalog.ts";
import type { StagedCell } from "./queue.ts";

export type PoolCell = {
  rigKey: string;
  modelSlug: string;
  bits: number | null;
  n: number;
  tokSOutMedian: number | null;
  tokSPrefillMedian?: number | null;
  maxContextTested?: number | null;
  engines?: string[];
};

export type PoolModel = { slug: string; hfId?: string; displayName?: string };

export type SiteClaim = {
  id: string;
  model_release_id: string;
  gpu_model_id: string;
  quantization_profile_id?: string | null;
  claimed_metrics?: Record<string, number>;
  source_url?: string | null;
  status?: string;
  created_at?: string;
};

export type Comparison = {
  pool: Array<PoolCell & { sameRig: boolean; sameBits: boolean }>;
  poolMedian: number | null;
  ratio: number | null;
  claims: SiteClaim[];
  sameSource: SiteClaim[];
};

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[._/\s]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

const PACKAGING = /^(gguf|awq|fp8|fp16|bf16|gptq|mlx|int4|int8|nvfp4|mxfp4|exl2|exl3|instruct|it|chat|hf|\d+bit|q\d\w*|w\d+a\d+|unsloth|dynamic|ud)$/;

/** True when the repo name is the release name plus packaging words only. */
export function modelMatches(releaseName: string, model: PoolModel): boolean {
  const name = slugify(releaseName);
  if (!name) return false;
  const repo = slugify((model.hfId ?? model.slug).split("/").pop() ?? model.slug);
  if (repo === name) return true;
  if (!repo.startsWith(name + "-")) return false;
  return repo
    .slice(name.length + 1)
    .split("-")
    .every((token) => PACKAGING.test(token));
}

export function rigStem(gpuId: string): string {
  return gpuId.replace(/^gpu-/, "");
}

/** "exact" for the single card at its memory size, "similar" for multi-card or other memory. */
export function rigMatch(gpuId: string, vramMib: number | undefined, rigKey: string): "exact" | "similar" | null {
  const stem = rigStem(gpuId);
  const gb = vramMib ? Math.round(vramMib / 1024) : null;
  if (gb && rigKey === `${stem}-${gb}gb`) return "exact";
  if (rigKey === stem) return "exact";
  if (rigKey.startsWith(stem + "-") || rigKey.includes("-" + stem + "-") || rigKey.endsWith("-" + stem)) {
    return "similar";
  }
  return null;
}

export function quantBits(catalog: Catalog, quantId: string | undefined): number | null {
  const bits = catalog.quants.find((quant) => quant.id === quantId)?.weight_bits;
  return typeof bits === "number" ? Math.floor(bits) : null;
}

export function compare(
  cell: StagedCell,
  catalog: Catalog,
  poolCells: PoolCell[],
  poolModels: PoolModel[],
  claims: SiteClaim[],
): Comparison {
  const release = catalog.models.find((model) => model.id === cell.model_release_id);
  const gpu = catalog.gpus.find((item) => item.id === cell.gpu_model_id);
  const releaseName = release?.release_name ?? cell.model_release_id.replace(/^model-/, "");
  const slugs = new Set(poolModels.filter((model) => modelMatches(releaseName, model)).map((model) => model.slug));
  const bits = quantBits(catalog, cell.quantization_profile_id);

  const pool = poolCells
    .filter((row) => slugs.has(row.modelSlug))
    .map((row) => {
      const rig = rigMatch(cell.gpu_model_id, gpu?.vram_mib, row.rigKey);
      return { ...row, rig };
    })
    .filter((row) => row.rig !== null)
    .map(({ rig, ...row }) => ({ ...row, sameRig: rig === "exact", sameBits: bits !== null && row.bits === bits }))
    .sort(
      (a, b) =>
        Number(b.sameRig) - Number(a.sameRig) ||
        Number(b.sameBits) - Number(a.sameBits) ||
        b.n - a.n,
    )
    .slice(0, 8);

  const best = pool.find((row) => row.sameRig && (bits === null || row.sameBits) && row.tokSOutMedian != null);
  const poolMedian = best?.tokSOutMedian ?? null;
  const ratio = poolMedian && cell.metric === "decode_tok_s" ? cell.value / poolMedian : null;

  const related = claims.filter(
    (claim) => claim.model_release_id === cell.model_release_id && claim.gpu_model_id === cell.gpu_model_id,
  );
  const sameSource = claims.filter((claim) => claim.source_url && claim.source_url === cell.source_url);
  return { pool, poolMedian, ratio, claims: related.slice(0, 6), sameSource };
}

/** Plain-language read of how far the number is from the site's median. */
export function ratioLabel(ratio: number | null): { text: string; tone: "ok" | "warn" | "bad" } | null {
  if (ratio === null || !Number.isFinite(ratio)) return null;
  if (ratio >= 0.67 && ratio <= 1.5) return { text: "perto da mediana do site", tone: "ok" };
  const times = ratio > 1 ? ratio : 1 / ratio;
  const text = `${times.toFixed(1)}× ${ratio > 1 ? "acima" : "abaixo"} da mediana do site`;
  return { text, tone: times >= 3 ? "bad" : "warn" };
}
