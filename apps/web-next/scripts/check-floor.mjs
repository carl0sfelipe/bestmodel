// check-floor.mjs — runs, models and rigs never go below what was published.
//
//   node scripts/check-floor.mjs <published stats.json> [candidate stats.json]
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const [published, candidate = fileURLToPath(new URL("../public/data/derived/stats.json", import.meta.url))] =
  process.argv.slice(2);
if (!published) throw new Error("usage: check-floor.mjs <published stats.json> [candidate stats.json]");

const totals = async (file) => JSON.parse(await readFile(file, "utf8")).totals;
const floor = await totals(published);
const now = await totals(candidate);

const drops = ["runs", "models", "rigs"].filter((key) => !(now[key] >= floor[key]));
for (const key of drops) console.error(`${key} fell from ${floor[key]} to ${now[key]}`);
if (drops.length) process.exit(1);
console.log(`floor ok: ${now.runs} runs, ${now.models} models, ${now.rigs} rigs (published: ${floor.runs}, ${floor.models}, ${floor.rigs})`);
