-- 0019_claim_source_dedup.sql — one claim per source x model x quant x GPU.
-- The same post used to become a new claim every time somebody sent it.
-- COALESCE because an unknown quant or GPU is still the same unknown: plain
-- NULLs would never collide. Claims without a source_url are not affected.

BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS run_claim_source_dedup_idx
  ON run_claim (
    source_url,
    model_release_id,
    COALESCE(quantization_profile_id, ''),
    COALESCE(gpu_model_id, '')
  )
  WHERE source_url IS NOT NULL;
COMMIT;
