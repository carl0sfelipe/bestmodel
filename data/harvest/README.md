# Harvested runs

Numbers found on the internet, on their way to `/claims`. They are `reported`
at most and never enter the measured pool.

1. Write the post as a fixture in `fixtures/` (copy `example-localllama.json`).
   Use catalog ids; leave out what the post does not say.
2. `uv run python infra/scripts/review_harvest.py add data/harvest/fixtures/<file>.json`
3. `uv run python infra/scripts/review_harvest.py queue`, open the source, then
   `approve <cell_id> --reviewer <you>` or `reject <cell_id> --reviewer <you>`.
   Or review in the panel at curadoria.bestmodel.run (`apps/curadoria`): it
   writes the same decision lines, as commits on the open curator PR.
4. `uv run python infra/scripts/publish_harvested_claims.py --dry-run`, then
   again without the flag and with `CAPTURE_BOT_TOKEN` set.

`staging.jsonl` and `decisions.jsonl` are committed: they are the record of who
approved what. Publishing is safe to repeat; the API answers 409 for a source it
already has. Models outside the catalog go to `catalog-missing.jsonl`, which
`infra/scripts/expand_catalog_from_hf.py --missing` reads.
