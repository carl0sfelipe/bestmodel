import Link from "next/link";

export function Masthead({ login, active, pending }: { login: string; active: "fila" | "decididos" | "novidades"; pending?: number }) {
  return (
    <header className="masthead">
      <div className="brand">
        <span className="prompt">$</span> curadoria<span className="dim">.bestmodel.run</span>
      </div>
      <nav className="tabs" aria-label="Seções">
        <Link href="/" className={active === "fila" ? "tab on" : "tab"}>
          Fila{typeof pending === "number" ? <span className="count">{pending}</span> : null}
        </Link>
        <Link href="/decididos" className={active === "decididos" ? "tab on" : "tab"}>
          Decididos
        </Link>
        <Link href="/novidades" className={active === "novidades" ? "tab on" : "tab"}>
          Novidades
        </Link>
      </nav>
      <form action="/api/auth/logout" method="post" className="who">
        <span className="dim">{login}</span>
        <button type="submit" className="link-button">Sair</button>
      </form>
    </header>
  );
}

export function Warnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <div className="warnings" role="status">
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </div>
  );
}
