# curadoria.bestmodel.run

The owner's private review panel for the harvest queue. It reads the same
files the scripts use and writes the same decision lines
`infra/scripts/review_harvest.py` writes, so the panel and the CLI can be used
side by side.

| Tab | What it does |
|---|---|
| **Fila** | Every staged cell with no decision yet: the number, the source link, the curator's note and excerpt from the fixture, and what the site already shows for that model and card (pool snapshot cells + recent claims). Approve, edit-then-approve (model, quantization, runtime, context, note) or reject with a reason. Several at once with the checkboxes. Keys: `j`/`k` move, `x` select, `a` approve, `e` edit, `r` reject, `o` open the source. |
| **Decididos** | Who decided what, when, and where the line sits. A decision still in an open PR can be undone. |
| **Novidades** | The curator's daily notes (`data/harvest/novidades/*.md`) as cards with their source links. Read-only. |

## Where decisions go

The panel never writes to `main`.

- A **lot** is `main` plus every open PR from this repository whose branch
  starts with `diario/` (the daily curator) or `curadoria/` (the panel's own).
- A decision is appended to `data/harvest/decisions.jsonl` on the newest open
  lot whose staging carries the cell, as one commit per click. Usually that is
  the curator's PR of the day, so numbers and verdicts merge together.
- A cell that only `main` carries, with no open lot, goes to a new
  `curadoria/decisoes-YYYY-MM-DD` branch and a PR is opened for it.
- Merging stays a person's job, and so does publishing:
  `uv run python infra/scripts/publish_harvested_claims.py --dry-run` after
  the merge, then without the flag.

The edit form only changes what the publisher reads from `binding`
(`model_release_id`, `quantization_profile_id`, `inference_runtime_id`,
`context_tokens`). Staging is immutable: a wrong card or number is a
rejection with a note, and the curator stages the source again.

## Who gets in

GitHub sign-in with no scope (the panel learns the login and drops the token),
checked against `CURATOR_GITHUB_LOGINS` on every request. The session is a
12-hour HMAC-signed cookie (`SESSION_SECRET`), `HttpOnly`, `Secure`,
`SameSite=Lax`. Everything but `/login` and the OAuth routes answers a
redirect or 401 without it, and server actions check the session again.
Every response carries `X-Robots-Tag: noindex`, `Cache-Control: private,
no-store` and a CSP; `robots.txt` disallows everything.

The write access lives in `GITHUB_TOKEN` on the server only: a fine-grained
token for this one repository with Contents and Pull requests read/write.

## Run locally

```bash
cd apps/curadoria
npm ci
CURADORIA_LOCAL_REPO=../.. CURADORIA_DEV_LOGIN=me npm run dev   # http://localhost:3100
```

With `CURADORIA_LOCAL_REPO` the panel reads and writes the checkout on disk
(decisions land in your working tree, like the CLI) and the login is skipped.
Both are refused on Vercel and in production builds. Against GitHub instead,
copy `.env.example` to `.env.local` and fill it in.

```bash
npm test            # queue, session, comparison, notes, GitHub store (fake API)
npx tsc --noEmit
npm run build
```

## Deploy (own Vercel project)

1. **GitHub OAuth App** — github.com → Settings → Developer settings → OAuth
   Apps → New. Homepage `https://curadoria.bestmodel.run`, callback
   `https://curadoria.bestmodel.run/api/auth/callback`. Keep the client id
   and a new client secret.
2. **Fine-grained token** — github.com → Settings → Developer settings →
   Fine-grained tokens. Repository access: only `carl0sfelipe/bestmodel`.
   Permissions: Contents read/write, Pull requests read/write.
3. **Vercel project** — Add New → Project → import `carl0sfelipe/bestmodel`
   again, Root Directory `apps/curadoria`, framework Next.js. Set the
   variables from `.env.example` (Production), with
   `SESSION_SECRET=$(openssl rand -base64 48)`. `vercel.json` skips builds
   when nothing under `apps/curadoria` changed.
4. **Domain** — in the project, Settings → Domains → add
   `curadoria.bestmodel.run`. Vercel shows the record to create at the DNS
   host of `bestmodel.run`, normally `CNAME curadoria → cname.vercel-dns.com`
   (use the value Vercel shows). If the DNS is on Cloudflare, leave the
   record **DNS only** (grey cloud) so Vercel can issue the certificate.
5. **Check** — open the domain in a private window: it must land on
   `/login`, and after signing in the queue must load. Turn on Vercel
   Deployment Protection for preview URLs too (Settings → Deployment
   Protection → Vercel Authentication), so preview builds are not reachable.

The API (`api.bestmodel.run`) needs nothing: the panel only reads its public
`/v1/claims` from the server side.
