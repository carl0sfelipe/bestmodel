// lib/queue.ts — the review queue, read from the same files the scripts use.
//
// data/harvest/staging.jsonl   cells the curator staged (never edited)
// data/harvest/decisions.jsonl one line per human decision (append-only)
//
// A "lot" is one git ref that carries those files: main, a curator branch
// (diario/*) or the panel's own branch for cells already on main. The rules
// mirror infra/scripts/review_harvest.py and packages/harvester/review_queue.py:
// a cell is pending until some lot has a decision for it, an approval needs
// binding.model_release_id, and two different decisions for one cell are a
// conflict the publisher refuses.

export type StagedCell = {
  cell_id: string;
  source_url: string;
  source_sha256?: string;
  gpu_model_id: string;
  model_release_id: string;
  recipe_id?: string | null;
  metric: string;
  value: number;
  unit: string;
  harvested_at?: string | null;
  quantization_profile_id?: string;
  inference_runtime_id?: string;
  context_tokens?: number;
};

export type Binding = {
  model_release_id: string;
  quantization_profile_id?: string;
  inference_runtime_id?: string;
  context_tokens?: number;
};

export type Decision = {
  cell_id: string;
  decision: "approved" | "rejected";
  reviewer: string;
  decided_at: string;
  binding?: Binding;
  note?: string;
};

export type Lot = {
  id: string;
  ref: string;
  label: string;
  kind: "main" | "curator" | "panel" | "local";
  prNumber?: number;
  prUrl?: string;
};

export type LotData = { lot: Lot; staging: StagedCell[]; decisions: Decision[] };

export type QueueItem = {
  cell: StagedCell;
  /** lots whose staging carries this cell */
  stagedIn: string[];
  decision?: Decision;
  /** lot that holds the decision; final when that lot is main (or local) */
  decidedIn?: string;
  final: boolean;
};

export const STAGING_PATH = "data/harvest/staging.jsonl";
export const DECISIONS_PATH = "data/harvest/decisions.jsonl";
export const FIXTURES_DIR = "data/harvest/fixtures";
export const NOVIDADES_DIR = "data/harvest/novidades";

export function parseJsonl<T>(text: string | null | undefined): T[] {
  if (!text) return [];
  const rows: T[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      throw new Error(`line ${index + 1} is not valid JSON`);
    }
  }
  return rows;
}

function isFinalLot(lot: Lot): boolean {
  return lot.kind === "main" || lot.kind === "local";
}

/** Every staged cell once, with where it lives and how (if at all) it was decided. */
export function buildQueue(lots: LotData[]): QueueItem[] {
  const items = new Map<string, QueueItem>();
  for (const { lot, staging } of lots) {
    for (const cell of staging) {
      const item = items.get(cell.cell_id);
      if (item) item.stagedIn.push(lot.id);
      else items.set(cell.cell_id, { cell, stagedIn: [lot.id], final: false });
    }
  }
  // final decisions win over ones still waiting for a merge
  const ordered = [...lots].sort((a, b) => Number(isFinalLot(b.lot)) - Number(isFinalLot(a.lot)));
  for (const { lot, decisions } of ordered) {
    for (const decision of decisions) {
      const item = items.get(decision.cell_id);
      if (!item || item.decision) continue;
      item.decision = decision;
      item.decidedIn = lot.id;
      item.final = isFinalLot(lot);
    }
  }
  return [...items.values()].sort(
    (a, b) =>
      String(b.cell.harvested_at ?? "").localeCompare(String(a.cell.harvested_at ?? "")) ||
      a.cell.source_url.localeCompare(b.cell.source_url) ||
      a.cell.model_release_id.localeCompare(b.cell.model_release_id),
  );
}

export function pendingItems(queue: QueueItem[]): QueueItem[] {
  return queue.filter((item) => !item.decision);
}

/**
 * Where a decision for this cell is written: the newest open branch (a
 * curator's diario/* PR, or the panel's own) whose staging carries the cell,
 * so the verdict rides in the PR the owner is already reviewing and two PRs
 * rarely both append to decisions.jsonl. A cell that only main carries, with
 * no open branch, goes to a new panel branch. Locally, the working tree.
 */
export function targetLot(item: QueueItem, lots: Lot[]): { lotId: string } | { panel: true } {
  const local = lots.find((lot) => lot.kind === "local");
  if (local) return { lotId: local.id };
  const open = lots
    .filter((lot) => lot.kind !== "main" && item.stagedIn.includes(lot.id))
    .sort((a, b) => (b.prNumber ?? 0) - (a.prNumber ?? 0));
  return open[0] ? { lotId: open[0].id } : { panel: true };
}

export type DecisionInput = {
  cell_id: string;
  decision: "approved" | "rejected";
  model_release_id?: string;
  quantization_profile_id?: string;
  inference_runtime_id?: string;
  context_tokens?: number | null;
  note?: string;
};

/** The decision line, shaped exactly like review_harvest.py writes it. */
export function makeDecision(cell: StagedCell, input: DecisionInput, reviewer: string, today: string): Decision {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error("today must be YYYY-MM-DD");
  if (!reviewer.trim()) throw new Error("reviewer is required");
  const record: Decision = {
    cell_id: cell.cell_id,
    decision: input.decision,
    reviewer: reviewer.trim(),
    decided_at: today,
  };
  if (input.decision === "approved") {
    const binding: Binding = { model_release_id: (input.model_release_id || cell.model_release_id).trim() };
    if (!binding.model_release_id) throw new Error("an approval needs a model");
    if (input.quantization_profile_id && input.quantization_profile_id !== cell.quantization_profile_id) {
      binding.quantization_profile_id = input.quantization_profile_id;
    }
    if (input.inference_runtime_id && input.inference_runtime_id !== cell.inference_runtime_id) {
      binding.inference_runtime_id = input.inference_runtime_id;
    }
    if (typeof input.context_tokens === "number" && input.context_tokens > 0 && input.context_tokens !== cell.context_tokens) {
      binding.context_tokens = Math.round(input.context_tokens);
    }
    record.binding = binding;
  }
  const note = input.note?.trim();
  if (note) record.note = note.slice(0, 500);
  return record;
}

/** Appends decisions to the file text. Refuses a second, different verdict for a cell. */
export function appendDecisions(existing: string | null, records: Decision[]): string {
  const current = parseJsonl<Decision>(existing);
  const seen = new Map(current.map((row) => [row.cell_id, row.decision]));
  const fresh: Decision[] = [];
  for (const record of records) {
    const previous = seen.get(record.cell_id);
    if (previous && previous !== record.decision) {
      throw new Error(`cell ${record.cell_id.slice(0, 8)} was already ${previous}`);
    }
    if (previous) continue;
    seen.set(record.cell_id, record.decision);
    fresh.push(record);
  }
  let text = existing ?? "";
  if (text && !text.endsWith("\n")) text += "\n";
  return text + fresh.map((record) => JSON.stringify(record) + "\n").join("");
}

/** Drops the decision lines for these cells (only ever used on a lot that is not merged). */
export function removeDecisions(existing: string | null, cellIds: string[]): string {
  const drop = new Set(cellIds);
  const kept = (existing ?? "")
    .split("\n")
    .filter((line) => line.trim())
    .filter((line) => {
      try {
        return !drop.has((JSON.parse(line) as Decision).cell_id);
      } catch {
        return true;
      }
    });
  return kept.length ? kept.join("\n") + "\n" : "";
}

/** Fixture notes keyed by source_url + model + gpu + quant, to show beside a cell. */
export type FixtureCell = {
  gpu_model_id: string;
  model_release_id: string;
  quantization_profile_id?: string;
  note?: string;
};
export type Fixture = { source_url: string; harvested_at?: string; note?: string; excerpt?: string; cells?: FixtureCell[] };

export function fixtureKey(sourceUrl: string, model: string, gpu: string, quant?: string | null): string {
  return [sourceUrl, model, gpu, quant ?? ""].join("|");
}

export function fixtureNotes(fixtures: Fixture[]): Map<string, { cellNote?: string; sourceNote?: string; excerpt?: string }> {
  const notes = new Map<string, { cellNote?: string; sourceNote?: string; excerpt?: string }>();
  for (const fixture of fixtures) {
    for (const cell of fixture.cells ?? []) {
      notes.set(fixtureKey(fixture.source_url, cell.model_release_id, cell.gpu_model_id, cell.quantization_profile_id), {
        cellNote: cell.note,
        sourceNote: fixture.note,
        excerpt: fixture.excerpt,
      });
    }
  }
  return notes;
}

export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}
