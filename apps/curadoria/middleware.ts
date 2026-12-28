// middleware.ts — nothing but the login page and the OAuth routes is served
// without a valid session. Pages and server actions check again on the server.
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, isAllowed, readSession } from "./lib/session.ts";

const OPEN = ["/login", "/api/auth/login", "/api/auth/callback", "/robots.txt"];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (OPEN.includes(pathname)) return NextResponse.next();

  const devBypass = process.env.CURADORIA_DEV_LOGIN && !process.env.VERCEL && process.env.NODE_ENV !== "production";
  if (devBypass) return NextResponse.next();

  const session = await readSession(request.cookies.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET);
  if (session && isAllowed(session.login, process.env.CURATOR_GITHUB_LOGINS)) return NextResponse.next();

  if (request.method !== "GET") return new NextResponse("not signed in", { status: 401 });
  const login = new URL("/login", request.url);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
