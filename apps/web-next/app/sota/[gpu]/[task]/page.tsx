import type { Metadata } from "next";
import Link from "next/link";
import { formatNumber } from "../../../../lib/engine";
import { searchSota } from "../../../../lib/sota-search";
import { currentView } from "../../../../lib/view-server";
import AgentView from "../../../_components/agent-view";

type Props = {
  params: Promise<{ gpu: string; task: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { gpu, task } = await params;
  return {
    title: `Best ${task} on ${gpu}`,
    description: `Verified SOTA local AI models and workflows for ${task} on ${gpu}, ranked by Pareto quality-speed frontier and time decay.`,
  };
}

export default async function ProgrammaticSotaPage({ params }: Props) {
  const { gpu, task } = await params;
  const { results } = searchSota({ task, gpu, limit: 25 });

  if ((await currentView()) === "agent") {
    return (
      <AgentView>
        {JSON.stringify(
          {
            contract: "bestmodel.sota.v1",
            gpu,
            task,
            count: results.length,
            results: results.map((r) => ({
              model: r.model.slug,
              rig: r.cell.rigKey,
              basis: r.basis,
              metric: r.metricLabel,
              value: r.metricValue,
              unit: r.metricUnit,
              pareto_score: r.paretoScore,
            })),
          },
          null,
          2,
        )}
      </AgentView>
    );
  }

  return (
    <main>
      <section className="feed-head">
        <h1>
          Best <code>{task}</code> on <code>{gpu}</code>
        </h1>
        <p className="feed-frame">
          Programmatic SOTA index for <strong>{task}</strong> on <strong>{gpu}</strong> ·{" "}
          <Link href={`/search?task=${encodeURIComponent(task)}&gpu=${encodeURIComponent(gpu)}`}>
            refine search
          </Link>{" "}
          · <Link href={`/sota/${gpu}/${task}?as=agent`}>agent JSON</Link>
        </p>
      </section>

      <section style={{ marginTop: "1.5rem" }}>
        {results.length === 0 ? (
          <p className="note">
            No verified runs yet for <code>{task}</code> on <code>{gpu}</code>.{" "}
            <Link href="/submit">Submit the first signed run</Link>.
          </p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "0.5rem" }}>Model / Workflow</th>
                  <th style={{ textAlign: "left", padding: "0.5rem" }}>Basis</th>
                  <th style={{ textAlign: "right", padding: "0.5rem" }}>Metric</th>
                  <th style={{ textAlign: "right", padding: "0.5rem" }}>Pareto Score</th>
                </tr>
              </thead>
              <tbody>
                {results.map((row) => (
                  <tr key={`${row.model.slug}-${row.cell.rigKey}`}>
                    <td style={{ padding: "0.5rem" }}>
                      <Link href={`/m/${row.model.slug}`}>{row.model.slug}</Link>
                    </td>
                    <td style={{ padding: "0.5rem" }}>
                      <code>{row.basis}</code>
                    </td>
                    <td style={{ textAlign: "right", padding: "0.5rem" }}>
                      {row.metricValue !== null
                        ? `${formatNumber(row.metricValue)} ${row.metricUnit}`
                        : "no data yet"}
                    </td>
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
