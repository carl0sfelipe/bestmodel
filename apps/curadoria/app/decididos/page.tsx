import { redirect } from "next/navigation";
import { currentSession } from "../../lib/auth.ts";
import { gpuName, modelName, quantName } from "../../lib/catalog.ts";
import { loadDashboard } from "../../lib/data.ts";
import { safeHref, sourceHost } from "../../lib/novidades.ts";
import { storeFromEnv } from "../../lib/store.ts";
import { Masthead, Warnings } from "../chrome.tsx";
import { UndoButton } from "./undo.tsx";

export const dynamic = "force-dynamic";

export default async function DecidedPage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  const dashboard = await loadDashboard(storeFromEnv());
  const { catalog } = dashboard;
  const decided = [...dashboard.decided].sort((a, b) =>
    String(b.decision?.decided_at).localeCompare(String(a.decision?.decided_at)),
  );
  return (
    <>
      <Masthead login={session.login} active="decididos" pending={dashboard.pending.length} />
      <Warnings warnings={dashboard.warnings} />
      <main className="page">
        <h1>Decididos</h1>
        <p className="lede">
          O registro de quem aprovou o quê. Uma decisão que ainda está num PR aberto pode ser desfeita aqui; depois do merge
          ela faz parte de <code>main</code>.
        </p>
        {decided.length === 0 ? (
          <div className="empty">Nenhuma decisão ainda.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Decisão</th>
                  <th>Medição</th>
                  <th style={{ textAlign: "right" }}>Valor</th>
                  <th>Fonte</th>
                  <th>Quem · quando</th>
                  <th>Onde</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {decided.map((card) => {
                  const decision = card.decision!;
                  const binding = decision.binding;
                  const href = safeHref(card.cell.source_url);
                  const edited = binding && binding.model_release_id !== card.cell.model_release_id;
                  return (
                    <tr key={card.cell.cell_id}>
                      <td>
                        <span className={decision.decision === "approved" ? "badge ok" : "badge bad"}>
                          {decision.decision === "approved" ? "aprovada" : "rejeitada"}
                        </span>
                      </td>
                      <td style={{ whiteSpace: "normal", minWidth: 220 }}>
                        {modelName(catalog, binding?.model_release_id ?? card.cell.model_release_id)}
                        {edited ? <span className="dim"> (era {modelName(catalog, card.cell.model_release_id)})</span> : null}
                        <div className="dim mono" style={{ fontSize: 11 }}>
                          {gpuName(catalog, card.cell.gpu_model_id)} · {quantName(catalog, binding?.quantization_profile_id ?? card.cell.quantization_profile_id)}
                        </div>
                        {decision.note ? <div style={{ fontSize: 12, marginTop: 4 }}>“{decision.note}”</div> : null}
                      </td>
                      <td className="num">
                        {card.cell.value} {card.cell.unit}
                      </td>
                      <td>
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer">
                            {sourceHost(href)} ↗
                          </a>
                        ) : (
                          sourceHost(card.cell.source_url)
                        )}
                      </td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {decision.reviewer} · {decision.decided_at}
                      </td>
                      <td>
                        {card.final ? (
                          <span className="dim">{dashboard.store === "local" ? "checkout local" : "main"}</span>
                        ) : card.decidedInUrl ? (
                          <a href={card.decidedInUrl} target="_blank" rel="noreferrer">
                            {card.decidedInLabel?.split(" · ")[0]} ↗
                          </a>
                        ) : (
                          card.decidedInLabel
                        )}
                      </td>
                      <td>{!card.final || dashboard.store === "local" ? <UndoButton cellId={card.cell.cell_id} /> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </>
  );
}
