import { redirect } from "next/navigation";
import { currentSession } from "../../lib/auth.ts";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  estado: "O login expirou no meio do caminho. Tente de novo.",
  github: "O GitHub não confirmou o login. Tente de novo.",
  acesso: "Essa conta do GitHub não tem acesso a este painel.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  if (await currentSession()) redirect("/");
  const { erro } = await searchParams;
  return (
    <main className="login">
      <div className="login-card">
        <div className="brand">
          <span className="prompt">$</span> curadoria<span className="dim">.bestmodel.run</span>
        </div>
        <h1 style={{ marginTop: 24 }}>Painel privado</h1>
        <p>Só a conta do GitHub autorizada entra. O login só confirma quem você é: o painel não pede acesso aos seus repositórios.</p>
        {erro && ERRORS[erro] ? <p className="error">{ERRORS[erro]}</p> : null}
        <a className="btn primary" href="/api/auth/login" style={{ width: "100%", marginTop: 8 }}>
          Entrar com GitHub
        </a>
      </div>
    </main>
  );
}
