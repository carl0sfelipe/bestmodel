# packages/release-radar/ — Map

Discovery, not measurement: which open-weight models were released per intent, so the
pool knows what to measure next. Stdlib only; one module.

| File | Content |
|---|---|
| `src/release_radar.py` | Hub listings per intent (trending + newest per pipeline tag, plus `SEARCH_TERMS`), originals only (another org's `base_model` = derivative; adapters and cross-org remixes dropped; same-org variants folded), `first_seen` kept across runs, `in_pool` from `models.json` hfIds, JSON + `RADAR.md` |
| `tests/test_release_radar.py` | offline behaviours against the real intent catalog |

Routine: `.github/workflows/release-radar.yml` runs daily, writes `data/release-radar/` on the
`release-radar` branch and keeps one PR open with `RADAR.md` as its body.

Change checklist:
- **New intent in the catalog** ⇒ add its Hub pipeline tags to `PIPELINE_TAGS` or a reason to
  `SKIPPED_INTENTS`; `test_every_catalog_intent_is_mapped_or_skipped_on_purpose` fails until you do.
- Never write radar rows into the pool or a cell: a release is not a number.
