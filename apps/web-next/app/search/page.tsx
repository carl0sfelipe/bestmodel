import Link from "next/link";
import { formatNumber } from "../../lib/engine";
import { INTENTS } from "../../lib/intents";
import { searchSota } from "../../lib/sota-search";
import { currentView } from "../../lib/view-server";
import AgentView from "../_components/agent-view";

export const metadata = {
  title: "Search SOTA Workflows & Models",
  description:
    "Deterministic search for the best local AI models and workflows by task and GPU, ranked by Pareto quality-speed frontier and time decay.",
};

type SearchPageProps = {
  searchParams: Promise<{ task?: string; gpu?: string; limit?: string }>;
};

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const sp = await searchParams;
  const task = sp.task ?? "";
  const gpu = sp.gpu ?? "";
  const limit = sp.limit ? Number(sp.limit) : 30;
  const { results } = searchSota({ task, gpu, limit });

  if ((await currentView()) === "agent") {
    const payload = {
      contract: "bestmodel.search.v1",
      query: { task: task || "all", gpu: gpu || "any" },
      ranking: "pareto(honesty * (capability + speed) * time_decay)",
      count: results.length,
      results: results.map((r) => ({
        model: r.model.slug,
        rig: r.cell.rigKey,
        basis: r.basis,
        metric: r.metricLabel,
        value: r.metricValue,
        unit: r.metricUnit,
        runs: r.cell.n,
        freshness: r.freshnessFactor,
        pareto_score: r.paretoScore,
      })),
    };
    return <AgentView>{JSON.stringify(payload, null, 2)}</AgentView>;
  }

  return (
    <main>
      <section className="feed-head">
        <h1>Search SOTA by Task + GPU</h1>
        <p className="feed-frame">
          Ranked by honesty basis (measured &gt; reported), capability × speed Pareto frontier, and
          time decay — never raw tok/s alone.
        </p>

        <form action="/search" method="get" className="ctl-bar" style={{ marginTop: "1.25rem" }}>
          <div className="ctl-group">
            <label className="ctl-label" htmlFor="search-task">
              task
            </label>
            <select id="search-task" name="task" defaultValue={task} className="select">
              <option value="">All tasks</option>
              <option value="talking-avatar">Talking Avatar / Lip-Sync</option>
              {INTENTS.map((intent) => (
                <option key={intent.id} value={intent.id}>
                  {intent.name}
                </option>
              ))}
            </select>
          </div>

          <div className="ctl-group">
            <label className="ctl-label" htmlFor="search-gpu">
              gpu / hardware
            </label>
            <input
              id="search-gpu"
              name="gpu"
              type="text"
              defaultValue={gpu}
              placeholder="e.g. rtx-3090, rtx-4090, m3-max"
              className="select"
            />
          </div>

          <div className="ctl-group">
            <button type="submit" className="btn primary">
              Search SOTA
            </button>
          </div>
        </form>
      </section>

      <section style={{ marginTop: "1.5rem" }}>
        <p className="summary">
          {results.length} matches for task <code>{task || "all"}</code> on{" "}
          <code>{gpu || "any hardware"}</code> ·{" "}
          <Link href={`/search?task=${encodeURIComponent(task)}&gpu=${encodeURIComponent(gpu)}&as=agent`}>
            JSON agent view
          </Link>
        </p>

        {results.length === 0 ? (
          <p className="note">
            No measured or reported runs match this exact task + GPU combination yet.{" "}
            <Link href="/submit">Submit a signed run</Link> to establish the first anchor.
          </p>
        ) : (
          <div style={{ overflowX: "auto", marginTop: "1rem" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "0.5rem" }}>Model / Workflow</th>
                  <th style={{ textAlign: "left", padding: "0.5rem" }}>Hardware</th>
                  <th style={{ textAlign: "left", padding: "0.5rem" }}>Basis</th>
                  <th style={{ textAlign: "right", padding: "0.5rem" }}>Metric</th>
                  <th style={{ textAlign: "right", padding: "0.5rem" }}>Runs</th>
                  <th style={{ textAlign: "right", padding: "0.5rem" }}>Pareto Score</th>
                </tr>
              </thead>
              <tbody>
                {results.map((row) => (
                  <tr key={`${row.model.slug}-${row.cell.rigKey}`}>
                    <td style={{ padding: "0.5rem" }}>
                      <Link href={`/m/${row.model.slug}`}>{row.model.slug}</Link>
                    </td>
                    <td style={{ padding: "0.5rem" }}>{row.cell.rigKey}</td>
                    <td style={{ padding: "0.5rem" }}>
                      <code>{row.basis}</code>
                    </td>
                    <td style={{ textAlign: "right", padding: "0.5rem" }}>
                      {row.metricValue !== null
                        ? `${formatNumber(row.metricValue)} ${row.metricUnit}`
                        : "no data yet"}
                    </td>
                    <td style={{ textAlign: "right", padding: "0.5rem" }}>{row.cell.n}</td>
                    <td style={{ textAlign: "right", padding: "0.5rem" }}>
                      <strong>{row.paretoScore}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
