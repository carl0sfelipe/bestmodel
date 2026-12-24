# apps/pool-backend/ — Map

The pipeline behind the site's numbers: syncs localmaxxing's public pool into
SQLite, applies roofline plausibility curation, exports the derived JSONs, and
serves a local match API on port 8790. `.github/workflows/pool-refresh.yml`
runs it every Monday and `src/publish_web_next.py` writes the result to
`apps/web-next/public/data/derived`.

- Read order: `README.md` -> `specs/`. The executor contract
  (`CONTRATO-GLOBAL.md`, `ESTADO.md`, `PROMPT-EXECUTOR.md`) is not in this
  public tree.
- Own uv project + SQLite by design — deliberately NOT wired to the Phase-0
  Postgres/Redis/gate. Do not import `apps/` or `packages/`.
- Intent categories are read by path from `packages/intent-catalog/catalog.json`
  (`BESTMODEL_INTENT_CATALOG` overrides). Adding an intent is a catalog row,
  not an edit here.
- Shared-machine port rules apply (see CONTRATO §3); only port 8790.
