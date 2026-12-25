import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appDir, "../..");

/**
 * The app calls the API through lib/social.ts, whose base is
 * NEXT_PUBLIC_API_BASE ?? "". On Vercel that variable holds the absolute
 * https://api.bestmodel.run, so requests leave the origin directly and the
 * rewrite below never fires.
 *
 * Locally the base is "" and /v1/* would otherwise hit Next itself — which is
 * exactly the "the wall could not be loaded — HTTP 404" the owner saw. The
 * rewrite only registers when an origin is actually known, so a production
 * build can never silently proxy to a localhost that isn't there.
 *
 * Set API_ORIGIN in any deploy that wants same-origin /v1 (compose: http://api:8000).
 */
const API_ORIGIN =
  process.env.API_ORIGIN ??
  (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8010" : null);

/**
 * Pages are mostly static and Next hydrates them with inline scripts, so a
 * nonce would force every route to render per request; script-src therefore
 * keeps 'unsafe-inline'. The rest of the policy still limits where data can be
 * sent, blocks framing and refuses plugins and foreign base/form targets.
 */
const isDev = process.env.NODE_ENV === "development";
const connectSrc = ["'self'", "https://api.bestmodel.run"];
if (process.env.NEXT_PUBLIC_API_BASE) {
  connectSrc.push(new URL(process.env.NEXT_PUBLIC_API_BASE).origin);
}
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  `connect-src ${[...new Set(connectSrc)].join(" ")}${isDev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // /cli renders docs/agent-quickstart.md at request time (S33: one source of
  // truth); tracing ships the file with the server bundle on Vercel.
  outputFileTracingIncludes: {
    "/cli": ["../docs/agent-quickstart.md"],
    "/blog": ["./content/blog/**/*.mdx"],
    "/blog/[slug]": ["./content/blog/**/*.mdx"],
  },
  // The intent catalog lives at the repo root, outside this app. Trace it;
  // do not copy catalog.json into the app.
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  // The first console was a static page with its own sign-in, which stopped
  // working when passkeys moved to /console. Old links land on the live one.
  async redirects() {
    return [
      { source: "/console/index.html", destination: "/console", permanent: false },
      { source: "/em-breve/melhor-modelo-por-tarefa", destination: "/search", permanent: false },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async rewrites() {
    if (!API_ORIGIN) return [];
    return [{ source: "/v1/:path*", destination: `${API_ORIGIN}/v1/:path*` }];
  },
};

export default nextConfig;
