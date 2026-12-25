import Link from "next/link";
import { formatNumber, loadDerived, topRigs } from "../../lib/engine";
import { fetchPicks, parsePickQuery, PICK_INTENTS, pickPath, unitOf, type Pick, type PickAnswer, type PickQuery } from "../../lib/pick";
import { SERVER_API_BASE } from "../../lib/server-api";
import { sugerirSlugs } from "../../lib/sugerir-slugs";
import { currentView } from "../../lib/view-server";
import AgentView from "../_components/agent-view";

export const metadata = {
  title: "Find a model",
  description: "Pick a task and a machine. The answer is a list of models people have run on that machine, with the speed, the memory and the source of each number.",
};

const DEFAULT_RIG = "rtx-3090-24gb";
const ORDER = "Order: confidence of the number, then eval score, then speed. A score from fewer than 3 evaluations comes after the better supported ones, and a model with no score comes last.";

const speed = (pick: Pick) => `${formatNumber(pick.perf.value, 2)} ${unitOf(pick.perf.metric)}`;
const memory = (pick: Pick) => (pick.vram_peak_gib == null ? "not stated" : `${formatNumber(pick.vram_peak_gib)} GB`);
const score = (pick: Pick) =>
  pick.quality.eval_score == null ? "no data yet" : `${formatNumber(pick.quality.eval_score, 2)}${pick.quality.n_evals ? ` (${pick.quality.n_evals} ${pick.quality.n_evals === 1 ? "eval" : "evals"})` : ""}`;

function agentText(query: PickQuery, answer: PickAnswer): string {
  const rows = !answer.ok
    ? [`  no answer: ${answer.detail}`]
    : answer.picks.length === 0
      ? ["  no data yet: nobody reported this task on this machine within this memory."]
      : answer.picks.map((pick, index) =>
          `  ${String(index + 1).padStart(2)} | ${pick.model_id.padEnd(46)} | ${speed(pick).padEnd(18)} | ${memory(pick).padEnd(10)} | ${score(pick).padEnd(18)} | ${pick.confidence} | n=${pick.evidence.n_runs}`);
  return [
    "bestmodel.run / search — agent view",
    "",
    `task ${query.intent} · machine ${query.rig.key} · memory ${query.vram} GB`,
    ORDER,
    `Same data as JSON: https://api.bestmodel.run${pickPath(query)}`,
    "",
    "   # | model | speed | peak memory | eval score | confidence | runs",
    ...rows,
    "",
    `tasks: ${PICK_INTENTS.map((item) => item.id).join(", ")} · machines: /hardware?as=agent`,
  ].join("\n");
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const rigs = topRigs().map((rig) => ({ key: rig.key, label: rig.label, memGb: rig.memGb }));
  const query = parsePickQuery(params, rigs, DEFAULT_RIG);
  const agent = (await currentView()) === "agent";

  if (!query) {
    const asked = String(params.gpu ?? "");
    const similar = sugerirSlugs(asked.toLowerCase(), loadDerived().hardware.map((rig) => rig.key), 6);
    if (agent) return <AgentView>{[`machine not found: ${asked}`, "", "closest keys:", ...similar.map((key) => `  ${key}`)].join("\n")}</AgentView>;
    return (
      <main>
        <section className="page-head">
          <h1>That machine is not in the pool yet</h1>
          <p>Nobody has sent a run from it. The closest ones:</p>
          <p>{similar.map((key) => <Link key={key} className="wall-action" style={{ marginRight: 16 }} href={`/search?gpu=${key}`}>{key}</Link>)}</p>
        </section>
      </main>
    );
  }

  const answer = await fetchPicks(SERVER_API_BASE, query);
  if (agent) return <AgentView>{agentText(query, answer)}</AgentView>;

  return (
    <main>
      <section className="page-head">
        <p className="kicker">bestmodel.run / search</p>
        <h1>Which model should you run?</h1>
        <p>Choose the task and the machine. Every line below is a run somebody reported on that machine.</p>
        <form className="toolbar" method="get" action="/search">
          <label><span className="ctl-label">Task</span>
            <select className="select" name="task" defaultValue={query.intent}>
              {PICK_INTENTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select></label>
          <label><span className="ctl-label">Machine</span>
            <select className="select" name="gpu" defaultValue={query.rig.key}>
              {rigs.map((rig) => <option key={rig.key} value={rig.key}>{rig.label}</option>)}
            </select></label>
          <label><span className="ctl-label">Free GB (optional)</span>
            <input className="select" name="vram" inputMode="decimal" size={6} placeholder={query.rig.memGb == null ? "GB" : String(query.rig.memGb)} defaultValue={query.vram === query.rig.memGb || !query.vram ? "" : String(query.vram)} /></label>
          <button className="btn primary" type="submit" style={{ alignSelf: "end" }}>Find</button>
        </form>
      </section>

      {!answer.ok ? (
        <p className="banner" data-k="bad" role="alert">No answer right now: {answer.detail}. The <Link href={`/wall?rig=${query.rig.key}`}>pool</Link> still lists every run.</p>
      ) : answer.picks.length === 0 ? (
        <p className="banner" data-k="note" role="status">
          No data yet: nobody reported this task on {query.rig.label} within {query.vram} GB. <Link href="/submit">Send the first run</Link>.
        </p>
      ) : (
        <>
          <p className="summary">{answer.picks.length} models on {query.rig.label} within {query.vram} GB · snapshot {answer.snapshotAt.slice(0, 10)}</p>
          <div className="wall-list">
            {answer.picks.map((pick, index) => (
              <article className="wall-row" key={`${pick.model_id}-${pick.bits}-${index}`}>
                <div className="wall-head">
                  <span className="rank">{index + 1}</span>
                  <Link className="wall-model" href={`/m/${pick.model_id}`}>{pick.hf_repo ?? pick.model_id}</Link>
                  <span className="badge basis-reported">{pick.confidence}</span>
                </div>
                <p className="wall-speed">{speed(pick)}</p>
                <p className="wall-meta">
                  peak memory {memory(pick)} · eval score {score(pick)}
                  {pick.bits ? ` · ${pick.bits}-bit` : ""}{pick.runtime && pick.runtime !== "custom" ? ` · ${pick.runtime}` : ""} · {pick.evidence.n_runs} {pick.evidence.n_runs === 1 ? "run" : "runs"}
                </p>
              </article>
            ))}
          </div>
          <p className="note">{ORDER}</p>
        </>
      )}
    </main>
  );
}
