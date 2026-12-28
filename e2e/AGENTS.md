# e2e/ — Map

Launch tests in a real browser: passkey, OAuth, agent token, and the main
pages on desktop and at 390 px.

| Path | What it is |
|---|---|
| `tests/` | the specs; `session.ts` holds the shared steps |
| `serve_api.py` | the real API with the two OAuth providers pointed at the fake one; refuses a remote database |
| `fake-provider.mjs` | GitHub and Hugging Face stand-in: client id, callback, scope, secret, single-use codes |
| `playwright.production.config.ts` | production, read only: runs `pages.spec.ts` and nothing else |
| `mutations.mjs` | breaks the product on purpose; each break must fail exactly the tests that cover it |
| `run.mjs` | starts Playwright and masks tokens in its output |

- CI runs them on every PR (`launch-tests` in `ci.yml`); the sabotage runs
  when this directory changes (`launch-tests-proof.yml`).
- Never point the account specs at production, and keep trace, screenshot and
  video off: they would store session tokens.
- A new spec needs an entry in `mutations.mjs` that makes it fail.
- What stays manual: consent on a real GitHub or Hugging Face account.
