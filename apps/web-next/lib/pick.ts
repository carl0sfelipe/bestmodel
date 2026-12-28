// pick.ts — the search page asks the same /v1/pick the agents ask, so the site
// and the API can never answer the same question in two different orders.

export const PICK_INTENTS = [
  { id: "chat", label: "chat and reasoning" },
  { id: "code", label: "code" },
  { id: "vision", label: "read images" },
  { id: "image.generate", label: "make images" },
  { id: "audio", label: "speech and audio" },
  { id: "video.generate", label: "make video" },
] as const;

export type PickIntent = (typeof PICK_INTENTS)[number]["id"];

export type Pick = {
  model_id: string;
  hf_repo: string | null;
  bits: number | null;
  runtime: string | null;
  vram_peak_gib: number | null;
  perf: { metric: string; value: number; concurrency: number };
  quality: { eval_score: number | null; n_evals: number | null };
  confidence: string;
  evidence: { n_runs: number; source_class: string | null; source: string };
};

export type PickAnswer =
  | { ok: true; picks: Pick[]; snapshotAt: string }
  | { ok: false; detail: string };

export type RigChoice = { key: string; label: string; memGb: number | null };
export type PickQuery = { intent: PickIntent; rig: RigChoice; vram: number };

const UNITS: Record<string, string> = {
  decode_tok_s: "tok/s",
  images_per_s: "images/s",
  audio_x_realtime: "× real time",
  video_frames_per_s: "frames/s",
};

export function unitOf(metric: string): string {
  return UNITS[metric] ?? metric;
}

/** The bar of model_pick.py: a score from fewer evaluations ranks after the others. */
const MIN_EVALS = 3;
type Scored = { score: number | null; evals: number };
const support = (item: Scored) => (item.score == null ? 2 : item.evals >= MIN_EVALS ? 0 : 1);

/** The order of /v1/pick before speed, for the home page, which answers offline. */
export function byScore(a: Scored, b: Scored): number {
  return support(a) - support(b) || (b.score ?? 0) - (a.score ?? 0);
}

type Params = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() ?? "";

/** Null when the rig in the address is not in the snapshot; never a silent swap. */
export function parsePickQuery(params: Params, rigs: readonly RigChoice[], fallbackRig: string): PickQuery | null {
  const wanted = first(params.gpu).toLowerCase() || fallbackRig;
  const rig = rigs.find((item) => item.key === wanted);
  if (!rig) return null;
  const intent = PICK_INTENTS.find((item) => item.id === first(params.task))?.id ?? "chat";
  const asked = Number(first(params.vram));
  const vram = Number.isFinite(asked) && asked > 0 ? asked : rig.memGb ?? 0;
  return { intent, rig, vram };
}

export function pickPath({ intent, rig, vram }: PickQuery, limit = 20): string {
  return `/v1/pick?${new URLSearchParams({ intent, gpu: rig.key, vram_gib: String(vram), limit: String(limit) })}`;
}

export async function fetchPicks(base: string, query: PickQuery, fetcher: typeof fetch = fetch): Promise<PickAnswer> {
  if (!(query.vram > 0)) return { ok: false, detail: "this machine has no stated memory, so write how many GB you have" };
  try {
    const response = await fetcher(`${base}${pickPath(query)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
      next: { revalidate: 300 },
    } as RequestInit);
    if (!response.ok) return { ok: false, detail: `the API answered HTTP ${response.status}` };
    const body = await response.json();
    return { ok: true, picks: body.picks ?? [], snapshotAt: body.snapshot_at ?? "" };
  } catch {
    return { ok: false, detail: "the API did not answer" };
  }
}
