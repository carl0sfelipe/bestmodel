// A stand-in for GitHub and Hugging Face. It is strict where they are strict:
// client id, registered callback, scope, client secret, single-use codes.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const API = "http://localhost:8000";
const PROVIDERS = {
  github: {
    clientId: "e2e-github",
    secret: "e2e-github-secret",
    scope: null,
    profile: { id: 4242, login: "octo-e2e", name: "Octo E2E" },
  },
  huggingface: {
    clientId: "e2e-huggingface",
    secret: "e2e-huggingface-secret",
    scope: "openid profile",
    profile: { sub: "hf-77", preferred_username: "hugs-e2e", name: "Hugs E2E" },
  },
};
const codes = new Map();
const tokens = new Map();
const calls = { exchange: 0 };

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "content-type": type });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:4010");
  if (url.pathname === "/calls") return send(res, 200, calls);
  const [, name, action] = url.pathname.split("/");
  const provider = PROVIDERS[name];
  if (!provider) return send(res, 404, { error: "not_found" });
  const callback = `${API}/v1/auth/oauth/${name}/callback`;

  if (action === "authorize") {
    const query = url.searchParams;
    const problem =
      query.get("client_id") !== provider.clientId ? "unknown client_id"
      : query.get("redirect_uri") !== callback ? "redirect_uri is not registered"
      : !query.get("state") ? "state is missing"
      : provider.scope && query.get("scope") !== provider.scope ? "wrong scope"
      : null;
    if (problem) return send(res, 400, `<h1>${problem}</h1>`, "text/html");
    const code = randomUUID();
    codes.set(code, name);
    const back = `${callback}?${new URLSearchParams({ code, state: query.get("state") })}`;
    return send(res, 200, `<h1>Fake ${name}</h1><a href="${back.replaceAll("&", "&amp;")}">Authorize</a>`, "text/html");
  }

  if (action === "token" && req.method === "POST") {
    calls.exchange += 1;
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const valid =
      codes.get(body.code) === name &&
      body.client_id === provider.clientId &&
      body.client_secret === provider.secret &&
      body.redirect_uri === callback;
    codes.delete(body.code);
    if (!valid) return send(res, 400, { error: "invalid_grant" });
    const token = randomUUID();
    tokens.set(token, name);
    return send(res, 200, { access_token: token, token_type: "bearer" });
  }

  if (action === "user") {
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    return tokens.get(token) === name ? send(res, 200, provider.profile) : send(res, 401, { error: "invalid_token" });
  }
  return send(res, 404, { error: "not_found" });
}).listen(4010, "127.0.0.1");
