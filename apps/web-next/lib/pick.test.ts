import assert from "node:assert/strict";
import test from "node:test";
import { byScore, fetchPicks, parsePickQuery, pickPath } from "./pick.ts";

const RIGS = [
  { key: "rtx-3090-24gb", label: "RTX 3090 24GB", memGb: 24 },
  { key: "mystery", label: "Mystery", memGb: null },
];

test("defaults: chat on the fallback rig with all of its memory", () => {
  const query = parsePickQuery({}, RIGS, "rtx-3090-24gb");
  assert.equal(pickPath(query!), "/v1/pick?intent=chat&gpu=rtx-3090-24gb&vram_gib=24&limit=20");
});

test("an unknown rig is said, never swapped; an unknown task falls to chat", () => {
  assert.equal(parsePickQuery({ gpu: "rtx-9999" }, RIGS, "rtx-3090-24gb"), null);
  assert.equal(parsePickQuery({ task: "dance" }, RIGS, "rtx-3090-24gb")?.intent, "chat");
});

test("a negative or broken memory falls back to the rig", () => {
  for (const vram of ["-3", "abc", ""]) assert.equal(parsePickQuery({ vram }, RIGS, "rtx-3090-24gb")?.vram, 24);
  assert.equal(parsePickQuery({ vram: "10.5" }, RIGS, "rtx-3090-24gb")?.vram, 10.5);
});

test("the order of the API is kept, and a failure is not an empty answer", async () => {
  const query = parsePickQuery({}, RIGS, "rtx-3090-24gb")!;
  const picks = [{ model_id: "b" }, { model_id: "a" }];
  const good = (async () => Response.json({ picks, snapshot_at: "2026-12-25" })) as typeof fetch;
  assert.deepEqual(await fetchPicks("", query, good), { ok: true, picks, snapshotAt: "2026-12-25" });
  const down = (async () => { throw new Error("down"); }) as typeof fetch;
  assert.equal((await fetchPicks("", query, down)).ok, false);
  const broken = (async () => new Response("", { status: 500 })) as typeof fetch;
  assert.deepEqual(await fetchPicks("", query, broken), { ok: false, detail: "the API answered HTTP 500" });
  const unknown = parsePickQuery({ gpu: "mystery" }, RIGS, "rtx-3090-24gb")!;
  assert.equal((await fetchPicks("", unknown, good)).ok, false);
});

test("the home orders scores as the API does", () => {
  const lucky = { score: 0.99, evals: 1 }, proven = { score: 0.87, evals: 3 }, none = { score: null, evals: 0 };
  assert.deepEqual([none, lucky, proven].sort(byScore), [proven, lucky, none]);
});
