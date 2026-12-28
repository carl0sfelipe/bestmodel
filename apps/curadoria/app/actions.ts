"use server";

import { revalidatePath } from "next/cache";
import { requireSession, reviewerName } from "../lib/auth.ts";
import { loadLots } from "../lib/data.ts";
import {
  DECISIONS_PATH,
  appendDecisions,
  buildQueue,
  makeDecision,
  removeDecisions,
  targetLot,
  todayUtc,
  type Decision,
  type DecisionInput,
  type Lot,
} from "../lib/queue.ts";
import { storeFromEnv } from "../lib/store.ts";

export type ActionResult = { ok: boolean; message: string; links: Array<{ label: string; url: string }> };

const PANEL_PR_BODY = [
  "Decisões tomadas no painel de curadoria sobre medições que já estavam em `main`.",
  "",
  "Cada linha em `data/harvest/decisions.jsonl` é uma decisão humana, no mesmo formato de `infra/scripts/review_harvest.py`.",
  "Publicar continua sendo um passo à parte: `uv run python infra/scripts/publish_harvested_claims.py --dry-run` depois do merge.",
].join("\n");

function summary(records: Decision[]): string {
  const approved = records.filter((record) => record.decision === "approved").length;
  const rejected = records.length - approved;
  return [approved && `approve ${approved}`, rejected && `reject ${rejected}`].filter(Boolean).join(", ");
}

function failure(error: unknown): ActionResult {
  return { ok: false, message: (error as Error).message || "algo deu errado", links: [] };
}

export async function decideCells(inputs: DecisionInput[]): Promise<ActionResult> {
  try {
    const session = await requireSession();
    if (!Array.isArray(inputs) || inputs.length === 0) return { ok: false, message: "nada selecionado", links: [] };
    if (inputs.length > 200) return { ok: false, message: "no máximo 200 por vez", links: [] };

    const store = storeFromEnv();
    const { lots, data } = await loadLots(store);
    const queue = new Map(buildQueue(data).map((item) => [item.cell.cell_id, item]));
    const reviewer = reviewerName(session);
    const today = todayUtc();

    const groups = new Map<string, { lot: Lot | null; records: Decision[] }>();
    for (const input of inputs) {
      if (input.decision !== "approved" && input.decision !== "rejected") throw new Error("decisão inválida");
      const item = queue.get(String(input.cell_id));
      if (!item) throw new Error(`a medição ${String(input.cell_id).slice(0, 8)} não está mais na fila`);
      if (item.decision) throw new Error(`a medição ${item.cell.cell_id.slice(0, 8)} já foi decidida`);
      const target = targetLot(item, lots);
      const key = "lotId" in target ? target.lotId : "__panel__";
      const group = groups.get(key) ?? { lot: "lotId" in target ? lots.find((lot) => lot.id === target.lotId) ?? null : null, records: [] };
      group.records.push(makeDecision(item.cell, input, reviewer, today));
      groups.set(key, group);
    }

    const links: ActionResult["links"] = [];
    for (const group of groups.values()) {
      let lot = group.lot ?? (await store.ensurePanelLot(today));
      const message = `chore(harvest): ${summary(group.records)} via curadoria\n\nReviewed-by: ${session.login} (curadoria.bestmodel.run)`;
      const commit = await store.updateFile(lot.ref, DECISIONS_PATH, (current) => appendDecisions(current, group.records), message);
      if (lot.kind === "panel" && !lot.prNumber && store.openPanelPull) lot = await store.openPanelPull(lot, PANEL_PR_BODY);
      if (lot.prUrl) links.push({ label: lot.label, url: lot.prUrl });
      else if (commit) links.push({ label: "commit", url: commit });
    }

    revalidatePath("/");
    revalidatePath("/decididos");
    const count = inputs.length;
    return {
      ok: true,
      message: store.kind === "local" ? `${count} decisão(ões) gravada(s) no checkout local` : `${count} decisão(ões) gravada(s) no PR`,
      links,
    };
  } catch (error) {
    return failure(error);
  }
}

export async function undoDecision(cellId: string): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const store = storeFromEnv();
    const { lots, data } = await loadLots(store);
    const item = buildQueue(data).find((entry) => entry.cell.cell_id === cellId);
    if (!item?.decision || !item.decidedIn) throw new Error("essa medição não tem decisão");
    const lot = lots.find((entry) => entry.id === item.decidedIn);
    if (!lot) throw new Error("não achei onde a decisão está");
    if (lot.kind === "main") throw new Error("essa decisão já está em main; desfazer exige um PR à mão");
    const message = `chore(harvest): undo decision ${cellId.slice(0, 8)} via curadoria\n\nReviewed-by: ${session.login} (curadoria.bestmodel.run)`;
    await store.updateFile(lot.ref, DECISIONS_PATH, (current) => removeDecisions(current, [cellId]), message);
    revalidatePath("/");
    revalidatePath("/decididos");
    return { ok: true, message: "decisão desfeita; a medição voltou para a fila", links: lot.prUrl ? [{ label: lot.label, url: lot.prUrl }] : [] };
  } catch (error) {
    return failure(error);
  }
}
