import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "../../../../lib/session.ts";

export async function POST(request: Request) {
  const response = NextResponse.redirect(new URL("/login", request.url), 303);
  response.cookies.delete({ name: SESSION_COOKIE, path: "/" });
  return response;
}
