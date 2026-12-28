// lib/store.ts — where the queue files are read from and written to.
//
// GitHubStore (production): the repository on GitHub, through a token that
// only the server holds. Writes are commits on a branch, never on main.
// LocalStore (development): a checkout on disk; writes edit the working tree,
// exactly like running review_harvest.py by hand.

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Lot } from "./queue.ts";

export type ReadOptions = { cacheSeconds?: number };

export interface RepoStore {
  readonly kind: "github" | "local";
  readonly baseRef: string;
  listLots(): Promise<Lot[]>;
  readText(ref: string, filePath: string, options?: ReadOptions): Promise<string | null>;
  listDir(ref: string, dirPath: string): Promise<string[]>;
  /** Read-modify-write one file in one commit. Returns the commit URL, if any. */
  updateFile(ref: string, filePath: string, change: (current: string | null) => string, message: string): Promise<string | null>;
  /** The panel's own branch for cells no open branch carries (created on demand). */
  ensurePanelLot(today: string): Promise<Lot>;
  /** Opens the pull request for a new panel branch, after its first commit. */
  openPanelPull?(lot: Lot, body: string): Promise<Lot>;
  repoUrl(ref: string, filePath?: string): string | null;
}

export type StoreConfig = {
  token: string;
  repo: string;
  baseRef: string;
  prefixes: string[];
  panelPrefix: string;
};

const API = "https://api.github.com";

export class GitHubStore implements RepoStore {
  readonly kind = "github" as const;
  readonly baseRef: string;
  private readonly config: StoreConfig;

  constructor(config: StoreConfig) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(config.repo)) throw new Error("CURADORIA_REPO must be owner/name");
    this.config = config;
    this.baseRef = config.baseRef;
  }

  private async gh(route: string, init: RequestInit & { accept?: string; cacheSeconds?: number } = {}): Promise<Response> {
    const { accept, cacheSeconds, ...rest } = init;
    const response = await fetch(API + route, {
      ...rest,
      headers: {
        Accept: accept ?? "application/vnd.github+json",
        Authorization: `Bearer ${this.config.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "bestmodel-curadoria",
        ...(rest.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(cacheSeconds ? { next: { revalidate: cacheSeconds } } : { cache: "no-store" }),
    } as RequestInit);
    return response;
  }

  private repoPath(suffix: string): string {
    return `/repos/${this.config.repo}${suffix}`;
  }

  private static encodePath(filePath: string): string {
    return filePath.split("/").map(encodeURIComponent).join("/");
  }

  async listLots(): Promise<Lot[]> {
    const lots: Lot[] = [{ id: this.baseRef, ref: this.baseRef, label: this.baseRef, kind: "main" }];
    const response = await this.gh(this.repoPath(`/pulls?state=open&per_page=100&base=${encodeURIComponent(this.baseRef)}`));
    if (!response.ok) throw new Error(`GitHub answered ${response.status} listing pull requests`);
    const pulls = (await response.json()) as Array<{
      number: number;
      title: string;
      html_url: string;
      head: { ref: string; repo: { full_name: string } | null };
    }>;
    for (const pull of pulls) {
      if (pull.head.repo?.full_name !== this.config.repo) continue; // never a fork
      const ref = pull.head.ref;
      if (!this.config.prefixes.some((prefix) => ref.startsWith(prefix))) continue;
      lots.push({
        id: ref,
        ref,
        label: `PR #${pull.number} · ${pull.title}`,
        kind: ref.startsWith(this.config.panelPrefix) ? "panel" : "curator",
        prNumber: pull.number,
        prUrl: pull.html_url,
      });
    }
    return lots;
  }

  async readText(ref: string, filePath: string, options: ReadOptions = {}): Promise<string | null> {
    const response = await this.gh(
      this.repoPath(`/contents/${GitHubStore.encodePath(filePath)}?ref=${encodeURIComponent(ref)}`),
      { accept: "application/vnd.github.raw+json", cacheSeconds: options.cacheSeconds },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} reading ${filePath}@${ref}`);
    return response.text();
  }

  async listDir(ref: string, dirPath: string): Promise<string[]> {
    const response = await this.gh(
      this.repoPath(`/contents/${GitHubStore.encodePath(dirPath)}?ref=${encodeURIComponent(ref)}`),
    );
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`GitHub answered ${response.status} listing ${dirPath}@${ref}`);
    const entries = (await response.json()) as Array<{ name: string; type: string }>;
    return Array.isArray(entries) ? entries.filter((entry) => entry.type === "file").map((entry) => entry.name) : [];
  }

  private async readWithSha(ref: string, filePath: string): Promise<{ text: string | null; sha?: string }> {
    const response = await this.gh(
      this.repoPath(`/contents/${GitHubStore.encodePath(filePath)}?ref=${encodeURIComponent(ref)}`),
    );
    if (response.status === 404) return { text: null };
    if (!response.ok) throw new Error(`GitHub answered ${response.status} reading ${filePath}@${ref}`);
    const body = (await response.json()) as { content: string; sha: string; encoding: string };
    return { text: Buffer.from(body.content, "base64").toString("utf-8"), sha: body.sha };
  }

  async updateFile(ref: string, filePath: string, change: (current: string | null) => string, message: string): Promise<string | null> {
    if (ref === this.baseRef) throw new Error("the panel never writes to the base branch");
    for (let attempt = 0; attempt < 3; attempt++) {
      const { text, sha } = await this.readWithSha(ref, filePath);
      const next = change(text);
      if (next === (text ?? "")) return null;
      const response = await this.gh(this.repoPath(`/contents/${GitHubStore.encodePath(filePath)}`), {
        method: "PUT",
        body: JSON.stringify({
          message,
          content: Buffer.from(next, "utf-8").toString("base64"),
          branch: ref,
          ...(sha ? { sha } : {}),
        }),
      });
      if (response.ok) {
        const body = (await response.json()) as { commit?: { html_url?: string } };
        return body.commit?.html_url ?? null;
      }
      if (response.status === 409 || response.status === 422) continue; // someone pushed in between
      throw new Error(`GitHub answered ${response.status} writing ${filePath}@${ref}`);
    }
    throw new Error(`${filePath}@${ref} kept changing under us; try again`);
  }

  async ensurePanelLot(today: string): Promise<Lot> {
    const lots = await this.listLots();
    const open = lots.find((lot) => lot.kind === "panel");
    if (open) return open;

    const base = await this.gh(this.repoPath(`/git/ref/heads/${encodeURIComponent(this.baseRef)}`));
    if (!base.ok) throw new Error(`GitHub answered ${base.status} reading ${this.baseRef}`);
    const baseSha = ((await base.json()) as { object: { sha: string } }).object.sha;

    let branch = `${this.config.panelPrefix}decisoes-${today}`;
    for (let suffix = 2; suffix < 10; suffix++) {
      const exists = await this.gh(this.repoPath(`/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`));
      if (exists.status === 404) break;
      branch = `${this.config.panelPrefix}decisoes-${today}-${suffix}`;
    }
    const created = await this.gh(this.repoPath("/git/refs"), {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
    });
    if (!created.ok) throw new Error(`GitHub answered ${created.status} creating ${branch}`);
    return { id: branch, ref: branch, label: branch, kind: "panel" };
  }

  /** Opens the PR for a panel branch once it has a commit. */
  async openPanelPull(lot: Lot, body: string): Promise<Lot> {
    if (lot.prNumber) return lot;
    const response = await this.gh(this.repoPath("/pulls"), {
      method: "POST",
      body: JSON.stringify({
        title: "Curadoria: decisões da fila de medições",
        head: lot.ref,
        base: this.baseRef,
        body,
      }),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} opening the pull request`);
    const pull = (await response.json()) as { number: number; html_url: string; title: string };
    return { ...lot, prNumber: pull.number, prUrl: pull.html_url, label: `PR #${pull.number} · ${pull.title}` };
  }

  repoUrl(ref: string, filePath?: string): string | null {
    const base = `https://github.com/${this.config.repo}`;
    return filePath ? `${base}/blob/${ref}/${filePath}` : `${base}/tree/${ref}`;
  }
}

export class LocalStore implements RepoStore {
  readonly kind = "local" as const;
  readonly baseRef = "working-tree";
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private resolve(filePath: string): string {
    const full = path.resolve(this.root, filePath);
    if (!full.startsWith(this.root + path.sep)) throw new Error("path escapes the repository");
    return full;
  }

  async listLots(): Promise<Lot[]> {
    return [{ id: "local", ref: this.baseRef, label: `checkout local (${this.root})`, kind: "local" }];
  }

  async readText(_ref: string, filePath: string): Promise<string | null> {
    try {
      return await fs.readFile(this.resolve(filePath), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async listDir(_ref: string, dirPath: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.resolve(dirPath), { withFileTypes: true });
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  async updateFile(_ref: string, filePath: string, change: (current: string | null) => string): Promise<string | null> {
    const current = await this.readText(_ref, filePath);
    const next = change(current);
    if (next !== (current ?? "")) await fs.writeFile(this.resolve(filePath), next, "utf-8");
    return null;
  }

  async ensurePanelLot(): Promise<Lot> {
    return (await this.listLots())[0];
  }

  repoUrl(): string | null {
    return null;
  }
}

export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): RepoStore {
  if (env.CURADORIA_LOCAL_REPO) {
    if (env.NODE_ENV === "production" && env.VERCEL) throw new Error("CURADORIA_LOCAL_REPO is for local runs only");
    return new LocalStore(env.CURADORIA_LOCAL_REPO);
  }
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is not set (or set CURADORIA_LOCAL_REPO to run on a checkout)");
  return new GitHubStore({
    token: env.GITHUB_TOKEN,
    repo: env.CURADORIA_REPO ?? "carl0sfelipe/bestmodel",
    baseRef: env.CURADORIA_BASE ?? "main",
    prefixes: (env.CURADORIA_BRANCH_PREFIXES ?? "diario/,curadoria/").split(",").map((p) => p.trim()).filter(Boolean),
    panelPrefix: env.CURADORIA_PANEL_PREFIX ?? "curadoria/",
  });
}
