// lib/auth.ts — server-side session check, shared by pages and actions.
import { cookies } from "next/headers";
import { SESSION_COOKIE, readSession, isAllowed, type Session } from "./session.ts";

/** A dev login only exists off Vercel and outside production builds. */
export function devLogin(): string | null {
  const login = process.env.CURADORIA_DEV_LOGIN;
  if (!login || process.env.VERCEL || process.env.NODE_ENV === "production") return null;
  return login;
}

export async function currentSession(): Promise<Session | null> {
  const dev = devLogin();
  if (dev) return { login: dev, exp: Math.floor(Date.now() / 1000) + 3600 };
  const jar = await cookies();
  const session = await readSession(jar.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET);
  // the allowlist is checked again on every request, so removing a login locks it out at once
  if (!session || !isAllowed(session.login, process.env.CURATOR_GITHUB_LOGINS)) return null;
  return session;
}

export async function requireSession(): Promise<Session> {
  const session = await currentSession();
  if (!session) throw new Error("not signed in");
  return session;
}

export function reviewerName(session: Session): string {
  return process.env.CURADORIA_REVIEWER?.trim() || session.login;
}
