import { joinCells, metricOf, type Cell, type Model, type Rig } from "./engine";
import { INTENTS } from "./intents";

export type SearchRow = {
  model: Model;
  rig: Rig | undefined;
  cell: Cell;
  basis: "measured" | "reported";
  metricLabel: string;
  metricValue: number | null;
  metricUnit: string;
  freshnessFactor: number;
  paretoScore: number;
};

const TASK_ALIASES: Record<string, string[]> = {
  "talking-avatar": ["video", "avatar", "lip-sync"],
  avatar: ["video", "avatar", "lip-sync"],
  video: ["video", "t2v", "i2v", "v2v"],
  image: ["image.generate", "image", "image-gen"],
  chat: ["chat", "text"],
  code: ["code", "coding"],
  audio: ["audio", "tts", "asr"],
  music: ["music"],
  "3d": ["3d", "image-to-3d"],
};

function normalizeSlug(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function halfLifeDaysForTask(task: string): number {
  const norm = task.toLowerCase();
  if (
    norm.includes("video") ||
    norm.includes("avatar") ||
    norm.includes("image") ||
    norm.includes("audio") ||
    norm.includes("3d")
  ) {
    return 90;
  }
  return 180;
}

export function computeTimeDecay(recordedAtIso: string | null | undefined, halfLifeDays: number): number {
  if (!recordedAtIso) return 0.75;
  const ts = Date.parse(recordedAtIso);
  if (!Number.isFinite(ts)) return 0.75;
  const ageDays = Math.max(0, (Date.now() - ts) / (1000 * 60 * 60 * 24));
  return Math.pow(0.5, ageDays / halfLifeDays);
}

export function searchSota(params: {
  task?: string | null;
  gpu?: string | null;
  limit?: number;
}): {
  task: string;
  gpu: string;
  results: SearchRow[];
  availableTasks: string[];
} {
  const taskRaw = (params.task ?? "").trim().toLowerCase();
  const gpuRaw = (params.gpu ?? "").trim().toLowerCase();
  const gpuSlug = normalizeSlug(gpuRaw);
  const limit = Math.max(1, Math.min(100, params.limit ?? 30));

  const taskTokens = taskRaw ? (TASK_ALIASES[taskRaw] ?? [taskRaw]) : [];
  const halfLife = halfLifeDaysForTask(taskRaw || "chat");

  const joined = joinCells();
  const filtered: SearchRow[] = [];

  for (const item of joined) {
    const { cell, model, rig, basis } = item;

    if (gpuSlug) {
      const rigKey = normalizeSlug(rig?.key ?? cell.rigKey ?? "");
      const rigLabel = normalizeSlug((rig as { label?: string } | undefined)?.label ?? "");
      if (!rigKey.includes(gpuSlug) && !rigLabel.includes(gpuSlug)) {
        continue;
      }
    }

    if (taskTokens.length > 0) {
      const cellCat = ((cell as Cell).category ?? "chat").toLowerCase();
      const modelSlug = model.slug.toLowerCase();
      const matched = taskTokens.some(
        (tok) => cellCat.includes(tok) || modelSlug.includes(tok),
      );
      if (!matched) continue;
    }

    const mm = metricOf(cell as { category?: string | null; [key: string]: unknown });
    const decodeTokS =
      typeof (cell as { p50?: number }).p50 === "number"
        ? (cell as { p50?: number }).p50!
        : typeof (cell as { tokPerSec?: number }).tokPerSec === "number"
          ? (cell as { tokPerSec?: number }).tokPerSec!
          : null;

    const metricLabel = mm ? mm.label : "decode";
    const metricValue = mm ? mm.value : decodeTokS;
    const metricUnit = mm ? mm.unit : "tok/s";

    // Honesty weight: measured outranks reported
    const honestyWeight = basis === "measured" ? 1.0 : 0.72;

    // Capability proxy: log-scaled parameter count prevents tiny 0.6B models
    // from dominating SOTA rankings purely on raw tok/s.
    const paramsB =
      typeof (model as { paramsB?: number }).paramsB === "number"
        ? (model as { paramsB?: number }).paramsB!
        : 7;
    const capabilityProxy = Math.log10(Math.max(1, paramsB) + 1) / Math.log10(100);

    // Speed score normalized logarithmically so both speed and capability matter
    const speedProxy =
      metricValue !== null && metricValue > 0
        ? Math.min(1, Math.log10(metricValue + 1) / 3)
        : 0.25;

    const recordedAt = (cell as { updatedAt?: string; recordedAt?: string }).updatedAt ??
      (cell as { recordedAt?: string }).recordedAt ??
      null;
    const freshnessFactor = computeTimeDecay(recordedAt, halfLife);

    const paretoScore = Number(
      (honestyWeight * (0.55 * capabilityProxy + 0.45 * speedProxy) * (0.4 + 0.6 * freshnessFactor) * 100).toFixed(2),
    );

    filtered.push({
      model,
      rig,
      cell: cell as Cell,
      basis,
      metricLabel,
      metricValue,
      metricUnit,
      freshnessFactor: Number(freshnessFactor.toFixed(3)),
      paretoScore,
    });
  }

  filtered.sort((a, b) => b.paretoScore - a.paretoScore);

  return {
    task: taskRaw || "all",
    gpu: gpuRaw || "any",
    results: filtered.slice(0, limit),
    availableTasks: INTENTS.map((i) => i.id),
  };
}
