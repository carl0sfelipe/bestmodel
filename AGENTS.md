# AGENTS.md — Master Map (bestmodel)

> **bestmodel** ([bestmodel.run](https://bestmodel.run)) is the open
> compatibility engine for local AI — it answers "which model can this machine
> run, how fast, and is it worth it?" from a signed, validated community
> measurement pool. Phase 0 is complete; Phase 1 is planned in
> `docs/backlog.md` + `specs/en/`.

## Read order (do this first)

1. This file (map + golden rules) — stop after the golden rules unless
   you are lost.
2. **`docs/POINTERS.md`** — pick a **job card**, OPEN only those paths.
   Do not ingest the rest of this list “because it is here”.
3. Then the nearest subtree `AGENTS.md` to the files you will touch.

The paths below are a **map** (where things live), not a mandatory ingest.
Cold-start on a fresh machine is the `cold-start` job in POINTERS
(`docs/agent-quickstart.md`). Strategy is the `fable-escalation` job.
A 2026-08 architecture graph still sits at `docs/architecture.md` and is
marked STALE in POINTERS — do not treat it as prod topology.

## Map system (where things live)

Every directory has an `AGENTS.md` acting as its map; the nearest one to your
edit wins. Root → subtree:

| Path | What it maps |
|---|---|
| `docs/POINTERS.md` | Job cards (OPEN/SKIP/STALE). Read this instead of ingesting the map |
| `docs/AGENTS.md` | Planning docs: architecture, findings, backlog, research |
| `docs/en/deploy.md` | Production runbook: Vercel front + Docker backend, backups, cloud migration, closed-source boundary |
| `infra/scripts/import_localmaxxing.py` | S22: localmaxxing pool → run_claims (owner-approved, idempotent per external_ref) |
| `infra/scripts/expand_catalog_from_hf.py` | S22: HF config.json → candidate model_release records (specs sourced, never invented) |
| `specs/en/AGENTS.md` | Executable specs (Phase 0: S00–S12 done; Phase 1+: L01, L02) |
| `infra/AGENTS.md` | Docker stack (ports!), migrations, seed, gate, scripts |
| `packages/AGENTS.md` | Shared Python packages (+ one per package) |
| `apps/AGENTS.md` | Services: public-api, intake-worker (+ one per app) |
| `apps/web-next/README.md` | The live site (Next.js on Vercel) and its snapshot |
| `apps/curadoria/README.md` | Private review panel for the harvest queue (curadoria.bestmodel.run, own Vercel project) |
| `apps/web/AGENTS.md` | Archived static site. Do not edit; `/v1/pick` and the CLIs still read its `data/derived` |
| `apps/pool-backend/AGENTS.md` | Pool sync, plausibility curation, local match API |
| `cli/benchmark-probe/AGENTS.md` | The Rust CLI (measurement agent) |
| `cli/comfy-lab/AGENTS.md` | Diffusion vertical tooling |
| `tests/AGENTS.md` | Root-level integration/regression suites |

External-facing LLM entry point: `llms.txt` (root). The deployed copy is
`apps/web-next/public/llms.txt`; the pool refresh rewrites its counts. The
reader's view (human vs agent) is resolved in `apps/web-next/middleware.ts`.

## Language & commit rules

- **All code, comments, identifiers, and commit messages: English.**
- Historical build specs under `apps/*/specs/` and `cli/comfy-lab/specs/`
  remain in Portuguese (frozen originals of how those components were built);
  new docs and specs are written in English.
- Commit per completed spec/story with a conventional message
  (`feat(S09): ...`, `docs: ...`).

## Workflow rules

- Specs are self-contained with acceptance commands: make acceptance pass
  before moving on.
- Python runs through `uv`; `make test` is the single test entry;
  `make gate` is the end-to-end gate.

## Golden rules / gotchas (learned the hard way)

1. **Ports**: the stack deliberately avoids common defaults — ours are
   postgres 5434, redis 6380, minio 9002/9003, meilisearch 7701.
   `make check-ports` guards this; `make infra-up` is the safe way up.
2. **Python import layout**: packages use flat modules exposed via pytest
   `pythonpath` (see root `pyproject.toml`); `apps/*/src/__init__.py`
   bootstraps sys.path for direct runs. Do not reintroduce `from src.x import`
   across packages.
3. **Stale processes**: interrupted gate runs leave workers/API alive and they
   will steal stream messages or ports. `pkill -f "src.worker"` before
   debugging queue issues.
4. **uv venv is path-bound**: after moving/renaming the repo,
   `rm -rf .venv && uv sync`.
5. **Cargo workspace**: binaries land in root `./target/debug/`, not per-crate
   dirs.
6. Real hardware numbers are precious: measured data (lab corpus) lives in
   `tests/regression/vram_error_harness.py`; never weaken assertions to make
   tests pass.

## Current status snapshot (keep updated)

- **How data gets in (2026-12).** Two paths; keep them apart.
  1. *Pool snapshot, weekly*: `.github/workflows/pool-refresh.yml` syncs
     localmaxxing, re-applies the lab runs in `apps/pool-backend`, curates,
     and pushes `data/pool-refresh-<date>` plus the "Pool refresh" issue. A
     person merges. It stops when the pool shrinks more than 5% or grows more
     than 60%, unless run by hand with `allow_big_change`.
  2. *Claims with a source*: fixture → `infra/scripts/review_harvest.py` →
     `infra/scripts/publish_harvested_claims.py` (`--dry-run` first). Always
     `reported`, never in the pool. See `data/harvest/README.md`.
- **What watches it**: the "Site watch" issue (`infra/scripts/site_watch.py`),
  the "Pool refresh" and "Release radar" issues, and `dependency-audit.yml`.
- **Known gap**: the weekly refresh writes only to `apps/web-next`. `/v1/pick`
  and the CLIs still read `apps/web/data/derived`, so they answer from the
  September pool until the owner decides where the shared snapshot lives.
- Phase 0: **COMPLETE** (S00–S12 committed; `make gate` green: infra → seed →
  pytest + cargo → CLI signed report → API 202 → worker validated →
  leaderboard; VRAM P50 error ~6%).
- Phase 1: **S13–S20 DONE** (auth; rigs/profiles; claims+voting with frozen
  priors; settle flow + reputation; follows/notifications/feed; share cards;
  web console oracle; embeddable badges + reputation-scaled rate limits).
  L02 social platform feature-complete; CLI --settle-claim shipped
  (B4 loop closed, integration gate PASS). Deployment artifacts live in
  deploy/ (compose prod stack, Caddy edge/tunnel profiles, backup scripts)
  with frontend on Vercel — see docs/en/deploy.md. **S22 DONE**: localmaxxing
  import (551 owner-approved claims live in prod, community-votable) +
  catalog expansion 57→76 models / 23→29 GPUs from HF configs.
  CLI v2 Local Lab (`specs/en/L01-cli-v2-local-lab.md`) planned; social spec:
  `specs/en/L02-social-platform.md`; backlog tracks B/C.
- **L08 DONE (branch feat/golive-social)**: the classic social layer — posts,
  comments, likes (migration 0018) — plus the go-live pass on the Next front:
  the console is a real route (passkey/OAuth sign-in, feed, notifications,
  profile), /mural is the live moderation queue, the profile is a record
  sheet, and CI builds the front. Spec: `specs/en/L08-classic-social-layer.md`.
  A post carries TEXT only — numbers belong in claims.
- Open decisions: backlog A1–A6 + roofline threshold calibration (finding F2).
  **S37:** intent catalog (`packages/intent-catalog/catalog.json`) is the
  only category list. v3 D4 item 3 (hand-edit PR #11) is superseded by
  `docs/direction-2026-09-21.md`. Music and image-to-3d are intents with no
  measured cells.
