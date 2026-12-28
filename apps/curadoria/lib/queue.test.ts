import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendDecisions,
  buildQueue,
  makeDecision,
  parseJsonl,
  pendingItems,
  removeDecisions,
  targetLot,
  type Decision,
  type Lot,
  type StagedCell,
} from "./queue.ts";

const cell = (id: string, extra: Partial<StagedCell> = {}): StagedCell => ({
  cell_id: id,
  source_url: "https://example.org/post",
  gpu_model_id: "gpu-rtx-3090",
  model_release_id: "model-qwen3-8b",
  metric: "decode_tok_s",
  value: 100,
  unit: "tok/s",
  harvested_at: "2026-12-27",
  quantization_profile_id: "q-gguf-q4-k-m",
  ...extra,
});

const main: Lot = { id: "main", ref: "main", label: "main", kind: "main" };
const diario: Lot = { id: "diario/2026-12-27", ref: "diario/2026-12-27", label: "PR #80", kind: "curator", prNumber: 80 };
const older: Lot = { id: "diario/2026-12-26", ref: "diario/2026-12-26", label: "PR #79", kind: "curator", prNumber: 79 };

test("a cell is pending until some lot decides it, and main's decision wins", () => {
  const decided: Decision = { cell_id: "b", decision: "approved", reviewer: "carlos", decided_at: "2026-12-27", binding: { model_release_id: "model-qwen3-8b" } };
  const queue = buildQueue([
    { lot: main, staging: [cell("a"), cell("b")], decisions: [decided] },
    { lot: diario, staging: [cell("a"), cell("b"), cell("c")], decisions: [{ ...decided, cell_id: "c", decision: "rejected" }] },
  ]);
  assert.equal(queue.length, 3);
  assert.deepEqual(pendingItems(queue).map((item) => item.cell.cell_id), ["a"]);
  const b = queue.find((item) => item.cell.cell_id === "b")!;
  assert.equal(b.final, true);
  const c = queue.find((item) => item.cell.cell_id === "c")!;
  assert.equal(c.final, false);
  assert.equal(c.decidedIn, diario.id);
});

test("decisions go to the newest open branch that carries the cell, else to the panel", () => {
  const queue = buildQueue([
    { lot: main, staging: [cell("a")], decisions: [] },
    { lot: older, staging: [cell("a"), cell("b")], decisions: [] },
    { lot: diario, staging: [cell("a"), cell("b"), cell("c")], decisions: [] },
  ]);
  const lots = [main, older, diario];
  const where = (id: string) => targetLot(queue.find((item) => item.cell.cell_id === id)!, lots);
  assert.deepEqual(where("a"), { lotId: diario.id });
  assert.deepEqual(where("c"), { lotId: diario.id });
  const onlyMain = buildQueue([{ lot: main, staging: [cell("z")], decisions: [] }]);
  assert.deepEqual(targetLot(onlyMain[0], [main]), { panel: true });
});

test("makeDecision writes the review_harvest.py shape and only the fields that changed", () => {
  const record = makeDecision(
    cell("a"),
    { cell_id: "a", decision: "approved", model_release_id: "model-qwen3-14b", quantization_profile_id: "q-gguf-q4-k-m", context_tokens: 8192, note: "  modelo era o 14B  " },
    "carlos",
    "2026-12-28",
  );
  assert.deepEqual(record, {
    cell_id: "a",
    decision: "approved",
    reviewer: "carlos",
    decided_at: "2026-12-28",
    binding: { model_release_id: "model-qwen3-14b", context_tokens: 8192 },
    note: "modelo era o 14B",
  });
  const rejected = makeDecision(cell("a"), { cell_id: "a", decision: "rejected" }, "carlos", "2026-12-28");
  assert.equal(rejected.binding, undefined);
  assert.throws(() => makeDecision(cell("a"), { cell_id: "a", decision: "approved" }, "", "2026-12-28"));
});

test("appendDecisions keeps the file append-only and refuses a contradicting verdict", () => {
  const first = makeDecision(cell("a"), { cell_id: "a", decision: "approved" }, "carlos", "2026-12-28");
  const text = appendDecisions(null, [first]);
  assert.equal(parseJsonl<Decision>(text).length, 1);
  assert.equal(appendDecisions(text, [first]), text, "an identical repeat is a no-op");
  const noNewline = text.trimEnd();
  const second = makeDecision(cell("b"), { cell_id: "b", decision: "rejected" }, "carlos", "2026-12-28");
  assert.equal(parseJsonl<Decision>(appendDecisions(noNewline, [second])).length, 2);
  assert.throws(() => appendDecisions(text, [{ ...first, decision: "rejected" }]), /already approved/);
});

test("removeDecisions drops only the named cells", () => {
  const a = makeDecision(cell("a"), { cell_id: "a", decision: "approved" }, "carlos", "2026-12-28");
  const b = makeDecision(cell("b"), { cell_id: "b", decision: "rejected" }, "carlos", "2026-12-28");
  const text = appendDecisions(null, [a, b]);
  assert.deepEqual(parseJsonl<Decision>(removeDecisions(text, ["a"])).map((row) => row.cell_id), ["b"]);
  assert.equal(removeDecisions(text, ["a", "b"]), "");
});
