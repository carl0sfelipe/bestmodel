import { redirect } from "next/navigation";
import { currentSession } from "../../lib/auth.ts";
import { loadDashboard } from "../../lib/data.ts";
import { safeHref, sourceHost } from "../../lib/novidades.ts";
import { storeFromEnv } from "../../lib/store.ts";
import { Masthead, Warnings } from "../chrome.tsx";

export const dynamic = "force-dynamic";

/** `code` spans in the curator's notes, everything else as plain text. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={index}>{part.slice(1, -1)}</code> : <span key={index}>{part}</span>,
      )}
    </>
  );
}

export default async function NovidadesPage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  const dashboard = await loadDashboard(storeFromEnv());
  return (
    <>
      <Masthead login={session.login} active="novidades" pending={dashboard.pending.length} />
      <Warnings warnings={dashboard.warnings} />
      <main className="page" style={{ maxWidth: 860 }}>
        <h1>Novidades</h1>
        <p className="lede">
          Programas, receitas e modelos que o curador anotou em <code>data/harvest/novidades</code>. Nada aqui é medição; é
          leitura para decidir o que entra no catálogo ou vira post.
        </p>
        {dashboard.novidades.length === 0 ? <div className="empty">Nenhuma nota do curador ainda.</div> : null}
        {dashboard.novidades.map((day) => (
          <section className="day" key={day.date}>
            <h2>{day.date}</h2>
            {day.sections.map((section) => (
              <div key={section.title}>
                <h3>{section.title}</h3>
                <ul>
                  {section.items.map((item, index) => {
                    const href = safeHref(item.url);
                    return (
                      <li key={index}>
                        <Inline text={item.text} />
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer">
                            {sourceHost(href)} ↗
                          </a>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </main>
    </>
  );
}
