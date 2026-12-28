// lib/session.ts — a signed, short-lived session cookie. No database: the
// cookie carries the GitHub login and an expiry, signed with SESSION_SECRET
// (HMAC-SHA256). Web Crypto only, so the same code runs in the middleware
// (edge) and in route handlers (node).

export const SESSION_COOKIE = "curadoria_session";
export const STATE_COOKIE = "curadoria_oauth_state";
export const SESSION_TTL_SECONDS = 60 * 60 * 12;

export type Session = { login: string; exp: number };

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function assertSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must be set to at least 32 characters");
  }
  return secret;
}

export async function signSession(session: Session, secret: string): Promise<string> {
  const body = base64url(encoder.encode(JSON.stringify(session)));
  const signature = base64url(await hmac(assertSecret(secret), body));
  return `${body}.${signature}`;
}

/** Returns the session only when the signature holds and it has not expired. */
export async function readSession(
  token: string | undefined,
  secret: string | undefined,
  now: number = Date.now(),
): Promise<Session | null> {
  if (!token || !secret || secret.length < 32) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  try {
    const expected = await hmac(secret, body);
    if (!sameBytes(expected, fromBase64url(signature))) return null;
    const session = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as Session;
    if (typeof session.login !== "string" || typeof session.exp !== "number") return null;
    if (session.exp * 1000 <= now) return null;
    return session;
  } catch {
    return null;
  }
}

/** Comma-separated GitHub logins allowed in. Case-insensitive, never empty-means-everyone. */
export function allowedLogins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowed(login: string, raw: string | undefined): boolean {
  const allowed = allowedLogins(raw);
  return allowed.length > 0 && allowed.includes(login.toLowerCase());
}

export function randomState(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(24)));
}
