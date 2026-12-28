// lib/catalog.ts — the catalog the claims API accepts (infra/seed/*.json),
// used to name ids in the panel and to fill the edit form.

export type ModelRelease = { id: string; release_name: string; family?: string; parameter_count_billion?: number };
export type GpuModel = { id: string; marketing_name: string; vram_mib: number; vendor?: string };
export type QuantProfile = { id: string; display_name: string; weight_bits: number };
export type Runtime = { id: string; engine?: string };

export type Catalog = {
  models: ModelRelease[];
  gpus: GpuModel[];
  quants: QuantProfile[];
  runtimes: Runtime[];
};

export const CATALOG_PATHS = {
  models: "infra/seed/model_releases.json",
  gpus: "infra/seed/gpu_models.json",
  quants: "infra/seed/quantization_profiles.json",
  runtimes: "infra/seed/inference_runtimes.json",
} as const;

export const EMPTY_CATALOG: Catalog = { models: [], gpus: [], quants: [], runtimes: [] };

/** The seed files are either a bare list or an object holding one list. */
export function seedList<T>(text: string | null): T[] {
  if (!text) return [];
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) return parsed as T[];
  if (parsed && typeof parsed === "object") {
    const first = Object.values(parsed as Record<string, unknown>).find(Array.isArray);
    if (first) return first as T[];
  }
  return [];
}

export function modelName(catalog: Catalog, id: string): string {
  return catalog.models.find((model) => model.id === id)?.release_name ?? id;
}

export function gpuName(catalog: Catalog, id: string): string {
  const gpu = catalog.gpus.find((item) => item.id === id);
  return gpu ? gpu.marketing_name.replace(/^NVIDIA (GeForce )?/, "") : id;
}

export function quantName(catalog: Catalog, id: string | undefined): string {
  if (!id) return "quantização não informada";
  return catalog.quants.find((quant) => quant.id === id)?.display_name ?? id;
}

export function inCatalog(catalog: Catalog, modelId: string): boolean {
  return catalog.models.length === 0 || catalog.models.some((model) => model.id === modelId);
}
