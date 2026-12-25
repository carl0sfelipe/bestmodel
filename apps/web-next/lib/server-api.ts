// server-api.ts — where server components read the API. The browser uses
// API_BASE from social.ts, which may be "" (same origin); a server has no origin.
export const SERVER_API_BASE = (
  process.env.API_ORIGIN || process.env.NEXT_PUBLIC_API_BASE || "https://api.bestmodel.run"
).replace(/\/$/, "");
