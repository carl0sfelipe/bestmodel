// Proof that the launch tests can fail. Each entry breaks one thing in the
// product; the suite must then fail in exactly the tests that cover it. A
// broken stack fails everything, so it cannot pass for a proof.
//
//   node mutations.mjs list            JSON array of names, for the CI matrix
//   node mutations.mjs break <name>    edit the source
//   node mutations.mjs verify <name>   run the suite and compare the failures
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runPlaywright } from "./run.mjs";

const WEB = "apps/web-next";
const SERVICES = "apps/public-api/src/services";
const MUTATIONS = {
  "passkey-sends-no-challenge": {
    file: `${WEB}/lib/auth.ts`, all: true,
    from: "      challenge,\n", to: "",
    breaks: [/^passkey: /, /^agent token: /],
  },
  "passkey-session-is-not-stored": {
    file: `${WEB}/lib/auth.ts`,
    from: "  setToken(verified.data.access_token);\n", to: "",
    breaks: [/^passkey: create/, /^passkey: a forged/, /^agent token: /],
  },
  "passkey-forged-signature-is-accepted": {
    file: `${SERVICES}/authenticate_passkey.py`,
    from: '        raise AuthError(400, f"assertion verification failed: {exc}") from exc',
    to: '        verification = type("V", (), {"new_sign_count": stored["sign_count"] + 1})',
    breaks: [/^passkey: a forged/],
  },
  "sign-out-keeps-the-token": {
    file: `${WEB}/app/console/console-client.tsx`,
    from: "    setToken(null);\n", to: "",
    breaks: [/^passkey: create/, /^passkey: a forged/, /: goes to the provider/],
  },
  "oauth-return-is-ignored": {
    file: `${WEB}/lib/auth.ts`,
    from: 'params.get("auth_token")', to: 'params.get("nothing")',
    breaks: [/: goes to the provider/],
  },
  "github-profile-is-misread": {
    file: `${SERVICES}/oauth_login.py`,
    from: 'data.get("login")', to: 'data.get("username")',
    breaks: [/^github: goes to the provider/],
  },
  "huggingface-scope-is-missing": {
    file: `${SERVICES}/oauth_login.py`,
    from: '"scope": "openid profile"', to: '"scope": None',
    breaks: [/^huggingface: goes to the provider/],
  },
  "oauth-state-is-not-verified": {
    file: `${SERVICES}/oauth_login.py`,
    from: "if not hmac.compare_digest(mac, _state_mac(nonce, ts, provider, index, link)):", to: "if False:",
    breaks: [/: an invalid state/],
  },
  "oauth-redirect-list-is-ignored": {
    file: "apps/public-api/src/routes/oauth_route.py",
    from: "    if redirect_uri not in oauth_login.ALLOWED_REDIRECT_URIS:\n",
    to: "    if redirect_uri not in oauth_login.ALLOWED_REDIRECT_URIS:\n        return RedirectResponse(redirect_uri, status_code=307)\n    if False:\n",
    breaks: [/: a redirect_uri outside/],
  },
  "revoked-token-still-works": {
    file: "apps/public-api/src/dependencies/auth_provider.py",
    from: 'if record.get("revoked_at") is not None:', to: "if False:",
    breaks: [/^agent token: /],
  },
  "token-list-is-empty": {
    file: `${SERVICES}/manage_auth_tokens.py`,
    from: "return session.list_auth_tokens_for_user(user_id)", to: "return []",
    breaks: [/^agent token: /],
  },
  "page-is-wider-than-the-screen": {
    file: `${WEB}/app/globals.css`, append: "\nfooter{min-width:1400px}\n",
    breaks: [/^page /],
  },
  "page-logs-an-error": {
    file: `${WEB}/app/console/console-client.tsx`,
    from: "  const [checked, setChecked] = useState(false);\n",
    to: '  const [checked, setChecked] = useState(false);\n  console.error("injected");\n',
    breaks: [/^page \/console /],
  },
  "page-answers-500": {
    file: `${WEB}/app/blog/page.tsx`,
    from: "  const posts = listPosts();\n", to: '  const posts = listPosts();\n  if (posts.length >= 0) throw new Error("injected");\n',
    breaks: [/^page \/blog /],
  },
};

const [action, name] = process.argv.slice(2);
const mutation = MUTATIONS[name];
if (action !== "list" && !mutation) throw new Error(`unknown mutation: ${name}`);

if (action === "list") {
  console.log(JSON.stringify(Object.keys(MUTATIONS)));
} else if (action === "break") {
  const file = fileURLToPath(new URL(`../${mutation.file}`, import.meta.url));
  const source = readFileSync(file, "utf8");
  if (mutation.from && !source.includes(mutation.from)) throw new Error(`${name}: nothing to break in ${mutation.file}`);
  const broken = mutation.append
    ? source + mutation.append
    : mutation.all ? source.replaceAll(mutation.from, mutation.to) : source.replace(mutation.from, mutation.to);
  writeFileSync(file, broken);
} else if (action === "verify") {
  await runPlaywright([], { E2E_RETRIES: "0" });
  const report = JSON.parse(readFileSync(new URL("results.json", import.meta.url), "utf8"));
  const specs = (suite) => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
  const all = report.suites.flatMap(specs);
  const failed = all.filter((spec) => !spec.ok).map((spec) => spec.title);
  const expected = all.map((spec) => spec.title).filter((title) => mutation.breaks.some((pattern) => pattern.test(title)));
  const missed = expected.filter((title) => !failed.includes(title));
  const extra = failed.filter((title) => !expected.includes(title));
  console.log(`\n${name}: ${failed.length} of ${all.length} tests failed`);
  if (!expected.length || missed.length || extra.length) {
    console.log(`not caught: ${missed.join(" | ") || "none"}\nunexpected failures: ${extra.join(" | ") || "none"}`);
    process.exitCode = 1;
  } else {
    console.log("PROVED: exactly the tests that cover it failed");
  }
}
