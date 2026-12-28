import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNovidades, safeHref } from "./novidades.ts";

test("parses sections, bullets and the trailing source link", () => {
  const day = parseNovidades(
    "2026-12-25",
    [
      "# Novidades — 2026-12-25",
      "",
      "Escrito por um agente.",
      "",
      "## Programas",
      "",
      "- Ollama v0.40.26 (24 dez): cache de prompt. https://releasebot.io/updates/ollama",
      "## Vazio",
      "## Modelos",
      "- GLM-5.4 sem link",
    ].join("\n"),
  );
  assert.equal(day.intro, "Escrito por um agente.");
  assert.deepEqual(day.sections.map((section) => section.title), ["Programas", "Modelos"]);
  assert.deepEqual(day.sections[0].items[0], { text: "Ollama v0.40.26 (24 dez): cache de prompt.", url: "https://releasebot.io/updates/ollama" });
  assert.equal(day.sections[1].items[0].url, null);
});

test("only http(s) links are ever rendered", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("https://example.org/a"), "https://example.org/a");
});
