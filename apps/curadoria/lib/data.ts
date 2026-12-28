// lib/data.ts — gathers everything the panel shows, server side only.

import { CATALOG_PATHS, EMPTY_CATALOG, seedList, type Catalog } from "./catalog.ts";
import { compare, type Comparison, type PoolCell, type PoolModel, type SiteClaim } from "./compare.ts";
import { parseNovidades, type NovidadesDay } from "./novidades.ts";
import {
  DECISIONS_PATH,
  FIXTURES_DIR,
  NOVIDADES_DIR,
  STAGING_PATH,
  buildQueue,
  fixtureKey,
  fixtureNotes,
  parseJsonl,
  targetLot,
  type Decision,
  type Fixture,
  type Lot,
  type LotData,
  type QueueItem,
  type StagedCell,
} from "./queue.ts";
import type { RepoStore } from "./store.ts";

export const POOL_PATH = "apps/web-next/public/data/derived/pool.json";
export const MODELS_PATH = "apps/web-next/public/data/derived/models.json";
const FIXTURE_LIMIT = 80;
const NOVIDADES_DAYS = 14;

export type Card = QueueItem & {
  notes?: { cellNote?: string; sourceNote?: string; excerpt?: string };
  comparison: Comparison;
  target: string;
  decidedInLabel?: string;
  decidedInUrl?: string;
};

export type Dashboard = {
  store: RepoStore["kind"];
  lots: Lot[];
  pending: Card[];
  decided: Card[];
  catalog: Catalog;
  novidades: NovidadesDay[];
  poolSnapshotAt: string | null;
  warnings: string[];
};

async function readLot(store: RepoStore, lot: Lot, warnings: string[]): Promise<LotData> {
  try {
    const [staging, decisions] = await Promise.all([
      store.readText(lot.ref, STAGING_PATH),
      store.readText(lot.ref, DECISIONS_PATH),
    ]);
    return { lot, staging: parseJsonl<StagedCell>(staging), decisions: parseJsonl<Decision>(decisions) };
  } catch (error) {
    warnings.push(`Não consegui ler a fila de ${lot.label}: ${(error as Error).message}`);
    return { lot, staging: [], decisions: [] };
  }
}

export async function loadLots(store: RepoStore): Promise<{ lots: Lot[]; data: LotData[]; warnings: string[] }> {
  const warnings: string[] = [];
  const lots = await store.listLots();
  const data = await Promise.all(lots.map((lot) => readLot(store, lot, warnings)));
  return { lots, data, warnings };
}

async function loadFixtures(store: RepoStore, lots: Lot[], warnings: string[]): Promise<Fixture[]> {
  const seen = new Set<string>();
  const fixtures: Fixture[] = [];
  // newest branches first: a fixture the curator just wrote lives only there.
  // Fixtures do not change once written, so their reads are cached.
  for (const lot of [...lots].reverse()) {
    const names = (await store.listDir(lot.ref, FIXTURES_DIR))
      .filter((name) => name.endsWith(".json") && !name.startsWith("example-"))
      .sort()
      .reverse()
      .slice(0, FIXTURE_LIMIT)
      .filter((name) => !seen.has(name));
    const texts = await Promise.all(names.map((name) => store.readText(lot.ref, `${FIXTURES_DIR}/${name}`, { cacheSeconds: 3600 })));
    names.forEach((name, index) => {
      seen.add(name);
      try {
        if (texts[index]) fixtures.push(JSON.parse(texts[index] as string) as Fixture);
      } catch {
        warnings.push(`O arquivo ${name} não é um JSON válido.`);
      }
    });
  }
  return fixtures;
}

async function loadCatalog(store: RepoStore, warnings: string[]): Promise<Catalog> {
  try {
    const [models, gpus, quants, runtimes] = await Promise.all(
      Object.values(CATALOG_PATHS).map((file) => store.readText(store.baseRef, file, { cacheSeconds: 900 })),
    );
    return { models: seedList(models), gpus: seedList(gpus), quants: seedList(quants), runtimes: seedList(runtimes) };
  } catch (error) {
    warnings.push(`Não consegui ler o catálogo: ${(error as Error).message}`);
    return EMPTY_CATALOG;
  }
}

async function loadPool(store: RepoStore, warnings: string[]) {
  try {
    const [pool, models] = await Promise.all([
      store.readText(store.baseRef, POOL_PATH, { cacheSeconds: 900 }),
      store.readText(store.baseRef, MODELS_PATH, { cacheSeconds: 900 }),
    ]);
    const poolJson = pool ? (JSON.parse(pool) as { snapshotAt?: string; cells?: PoolCell[] }) : {};
    const modelsJson = models ? (JSON.parse(models) as { models?: PoolModel[] }) : {};
    return { cells: poolJson.cells ?? [], models: modelsJson.models ?? [], snapshotAt: poolJson.snapshotAt ?? null };
  } catch (error) {
    warnings.push(`Não consegui ler o snapshot do site: ${(error as Error).message}`);
    return { cells: [], models: [], snapshotAt: null };
  }
}

/** The newest claims on the public API. A miss only hides the comparison. */
async function loadClaims(warnings: string[]): Promise<SiteClaim[]> {
  const api = (process.env.BESTMODEL_API ?? "https://api.bestmodel.run").replace(/\/$/, "");
  const claims: SiteClaim[] = [];
  try {
    for (let offset = 0; offset < 400; offset += 100) {
      const response = await fetch(`${api}/v1/claims?sort=recent&limit=100&offset=${offset}`, {
        headers: { "User-Agent": "bestmodel-curadoria" },
        next: { revalidate: 300 },
      } as RequestInit);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { items?: SiteClaim[] } | SiteClaim[];
      const items = Array.isArray(body) ? body : body.items ?? [];
      claims.push(...items);
      if (items.length < 100) break;
    }
  } catch (error) {
    warnings.push(`Não consegui ler as claims publicadas (${(error as Error).message}); a comparação mostra só o snapshot.`);
  }
  return claims;
}

async function loadNovidades(store: RepoStore, lots: Lot[]): Promise<NovidadesDay[]> {
  const byDate = new Map<string, NovidadesDay>();
  for (const lot of [...lots].reverse()) {
    const names = (await store.listDir(lot.ref, NOVIDADES_DIR))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
      .sort()
      .reverse()
      .slice(0, NOVIDADES_DAYS)
      .filter((name) => !byDate.has(name.slice(0, 10)));
    const texts = await Promise.all(names.map((name) => store.readText(lot.ref, `${NOVIDADES_DIR}/${name}`, { cacheSeconds: 600 })));
    names.forEach((name, index) => {
      const date = name.slice(0, 10);
      if (texts[index]) byDate.set(date, parseNovidades(date, texts[index] as string));
    });
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, NOVIDADES_DAYS);
}

export async function loadDashboard(store: RepoStore): Promise<Dashboard> {
  const { lots, data, warnings } = await loadLots(store);
  const [catalog, pool, claims, fixtures, novidades] = await Promise.all([
    loadCatalog(store, warnings),
    loadPool(store, warnings),
    loadClaims(warnings),
    loadFixtures(store, lots, warnings),
    loadNovidades(store, lots),
  ]);
  const notes = fixtureNotes(fixtures);
  const byId = new Map(lots.map((lot) => [lot.id, lot]));

  const cards: Card[] = buildQueue(data).map((item) => {
    const target = targetLot(item, lots);
    const targetLabel = "lotId" in target ? byId.get(target.lotId)?.label ?? target.lotId : "nova branch do painel (abre um PR)";
    const decidedIn = item.decidedIn ? byId.get(item.decidedIn) : undefined;
    return {
      ...item,
      notes: notes.get(
        fixtureKey(item.cell.source_url, item.cell.model_release_id, item.cell.gpu_model_id, item.cell.quantization_profile_id),
      ),
      comparison: compare(item.cell, catalog, pool.cells, pool.models, claims),
      target: targetLabel,
      decidedInLabel: decidedIn?.label,
      decidedInUrl: decidedIn?.prUrl,
    };
  });

  return {
    store: store.kind,
    lots,
    pending: cards.filter((card) => !card.decision),
    decided: cards.filter((card) => card.decision),
    catalog,
    novidades,
    poolSnapshotAt: pool.snapshotAt,
    warnings,
  };
}
