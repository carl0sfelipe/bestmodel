import { redirect } from "next/navigation";
import { currentSession } from "../lib/auth.ts";
import { loadDashboard } from "../lib/data.ts";
import { storeFromEnv } from "../lib/store.ts";
import { Masthead, Warnings } from "./chrome.tsx";
import { Review } from "./review.tsx";

export const dynamic = "force-dynamic";

export default async function QueuePage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  const dashboard = await loadDashboard(storeFromEnv());
  const lots = dashboard.lots.filter((lot) => lot.kind !== "main");
  return (
    <>
      <Masthead login={session.login} active="fila" pending={dashboard.pending.length} />
      <Warnings warnings={dashboard.warnings} />
      <main className="page">
        <h1>Fila de medições</h1>
        <p className="lede">
          Números que o curador achou na internet, esperando sua decisão. Aprovar ou rejeitar grava a linha em{" "}
          <code>data/harvest/decisions.jsonl</code>
          {dashboard.store === "local" ? " no checkout local." : " no PR do lote, nunca direto em main. Publicar continua sendo um passo seu."}
          {lots.length ? (
            <>
              {" "}Lotes abertos:{" "}
              {lots.map((lot, index) => (
                <span key={lot.id}>
                  {index ? ", " : ""}
                  {lot.prUrl ? (
                    <a href={lot.prUrl} target="_blank" rel="noreferrer">
                      {lot.label}
                    </a>
                  ) : (
                    lot.label
                  )}
                </span>
              ))}
              .
            </>
          ) : null}
        </p>
        <Review
          cards={dashboard.pending}
          catalog={dashboard.catalog}
          poolSnapshotAt={dashboard.poolSnapshotAt}
          latestNovidades={dashboard.novidades[0]?.date ?? null}
        />
      </main>
    </>
  );
}
