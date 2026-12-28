import { NextResponse, type NextRequest } from "next/server";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  STATE_COOKIE,
  isAllowed,
  signSession,
} from "../../../../lib/session.ts";

export const dynamic = "force-dynamic";

function back(request: NextRequest, error: string) {
  const url = new URL("/login", request.url);
  url.searchParams.set("erro", error);
  const response = NextResponse.redirect(url);
  response.cookies.delete({ name: STATE_COOKIE, path: "/api/auth" });
  return response;
}

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const expected = request.cookies.get(STATE_COOKIE)?.value;
  if (!code || !state || !expected || state !== expected) return back(request, "estado");

  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: process.env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
      redirect_uri: new URL("/api/auth/callback", request.url).toString(),
    }),
    cache: "no-store",
  });
  const token = (await tokenResponse.json().catch(() => ({}))) as { access_token?: string };
  if (!token.access_token) return back(request, "github");

  const userResponse = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token.access_token}`,
      "User-Agent": "bestmodel-curadoria",
    },
    cache: "no-store",
  });
  const user = (await userResponse.json().catch(() => ({}))) as { login?: string };
  // the GitHub token is dropped here: the panel keeps only the login
  if (!user.login || !isAllowed(user.login, process.env.CURATOR_GITHUB_LOGINS)) return back(request, "acesso");

  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const session = await signSession({ login: user.login, exp }, process.env.SESSION_SECRET ?? "");
  const response = NextResponse.redirect(new URL("/", request.url));
  response.cookies.set(SESSION_COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  response.cookies.delete({ name: STATE_COOKIE, path: "/api/auth" });
  return response;
}
