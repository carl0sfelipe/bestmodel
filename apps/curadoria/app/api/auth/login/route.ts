import { NextResponse } from "next/server";
import { STATE_COOKIE, randomState } from "../../../../lib/session.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID;
  if (!clientId) return new NextResponse("GITHUB_OAUTH_CLIENT_ID is not set", { status: 500 });
  const state = randomState();
  const callback = new URL("/api/auth/callback", request.url).toString();
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("allow_signup", "false");
  // no scope: the panel only needs to know who you are, never your repositories
  const response = NextResponse.redirect(authorize);
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/api/auth",
    maxAge: 600,
  });
  return response;
}
