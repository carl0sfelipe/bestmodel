import assert from "node:assert/strict";
import { test } from "node:test";
import { GitHubStore } from "./store.ts";

/** A tiny in-memory GitHub: branches of files, pulls, and the calls made. */
function fakeGitHub() {
  const branches = new Map<string, Map<string, { text: string; sha: string }>>([
    ["main", new Map([["data/harvest/staging.jsonl", { text: '{"cell_id":"a"}\n', sha: "s1" }]])],
    ["diario/2026-12-27", new Map()],
  ]);
  const pulls: any[] = [
    { number: 80, title: "Curador 27 dez", html_url: "https://github.com/o/r/pull/80", head: { ref: "diario/2026-12-27", repo: { full_name: "o/r" } } },
    { number: 81, title: "fork", html_url: "x", head: { ref: "diario/evil", repo: { full_name: "evil/r" } } },
    { number: 82, title: "deps", html_url: "x", head: { ref: "dependabot/x", repo: { full_name: "o/r" } } },
  ];
  const calls: string[] = [];
  let shaCounter = 10;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetcher = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    assert.match(String((init.headers as Record<string, string>).Authorization), /^Bearer t$/);
    const path = decodeURIComponent(url.pathname.replace("/repos/o/r", ""));
    if (path === "/pulls" && method === "GET") return json(200, pulls);
    if (path === "/pulls" && method === "POST") {
      const body = JSON.parse(String(init.body));
      return json(201, { number: 90, title: body.title, html_url: "https://github.com/o/r/pull/90" });
    }
    if (path.startsWith("/git/ref/heads/")) {
      const name = path.slice("/git/ref/heads/".length);
      return branches.has(name) ? json(200, { object: { sha: "head-" + name } }) : json(404, {});
    }
    if (path === "/git/refs" && method === "POST") {
      const body = JSON.parse(String(init.body));
      branches.set(body.ref.replace("refs/heads/", ""), new Map(branches.get("main")));
      return json(201, {});
    }
    if (path.startsWith("/contents/")) {
      const file = path.slice("/contents/".length);
      if (method === "PUT") {
        const body = JSON.parse(String(init.body));
        const files = branches.get(body.branch)!;
        const current = files.get(file);
        if (current && current.sha !== body.sha) return json(409, {});
        files.set(file, { text: Buffer.from(body.content, "base64").toString(), sha: "s" + shaCounter++ });
        return json(200, { commit: { html_url: `https://github.com/o/r/commit/${shaCounter}` } });
      }
      const files = branches.get(url.searchParams.get("ref") ?? "");
      const entry = files?.get(file);
      if (!entry) return json(404, {});
      const headers = init.headers as Record<string, string>;
      if (headers.Accept === "application/vnd.github.raw+json") return new Response(entry.text, { status: 200 });
      return json(200, { content: Buffer.from(entry.text).toString("base64"), sha: entry.sha, encoding: "base64" });
    }
    return json(500, { path });
  };
  return { branches, calls, fetcher };
}

function storeWith(fake: ReturnType<typeof fakeGitHub>) {
  globalThis.fetch = fake.fetcher as typeof fetch;
  return new GitHubStore({ token: "t", repo: "o/r", baseRef: "main", prefixes: ["diario/", "curadoria/"], panelPrefix: "curadoria/" });
}

test("lots are main plus this repo's curator branches, never forks or other PRs", async () => {
  const store = storeWith(fakeGitHub());
  const lots = await store.listLots();
  assert.deepEqual(lots.map((lot) => [lot.id, lot.kind, lot.prNumber]), [
    ["main", "main", undefined],
    ["diario/2026-12-27", "curator", 80],
  ]);
});

test("updateFile commits on the branch and refuses main", async () => {
  const fake = fakeGitHub();
  const store = storeWith(fake);
  await assert.rejects(() => store.updateFile("main", "data/harvest/decisions.jsonl", () => "x\n", "m"), /never writes/);
  const url = await store.updateFile("diario/2026-12-27", "data/harvest/decisions.jsonl", (current) => (current ?? "") + "line\n", "m");
  assert.match(String(url), /commit/);
  assert.equal(fake.branches.get("diario/2026-12-27")!.get("data/harvest/decisions.jsonl")!.text, "line\n");
  assert.equal(fake.branches.get("main")!.has("data/harvest/decisions.jsonl"), false);
});

test("the panel branch is created from main and gets its own pull request", async () => {
  const fake = fakeGitHub();
  const store = storeWith(fake);
  const lot = await store.ensurePanelLot("2026-12-28");
  assert.equal(lot.ref, "curadoria/decisoes-2026-12-28");
  assert.ok(fake.branches.has("curadoria/decisoes-2026-12-28"));
  await store.updateFile(lot.ref, "data/harvest/decisions.jsonl", () => "d\n", "m");
  const opened = await store.openPanelPull(lot, "body");
  assert.equal(opened.prNumber, 90);
  assert.ok(fake.calls.some((call) => call.startsWith("POST /repos/o/r/pulls")));
});
