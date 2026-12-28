"""A peak far below the weights was not measured on the card (issue #27)."""

from src.db import connect, migrate
from src.derive_export import CELLS_SQL


def test_an_impossible_peak_is_unknown_but_the_speed_stays(tmp_path, monkeypatch):
    monkeypatch.setenv("BESTMODEL_POOL_DB", str(tmp_path / "pool.sqlite3"))
    conn = connect()
    migrate(conn)
    conn.execute("INSERT INTO lm_rig (key, label, hw_class, mem_gb, gpu_count, run_count) VALUES ('r', 'R', 'DISCRETE_GPU', 24, 1, 0)")
    for slug, moe, peak in (("dense-wrong", 0, 0.1), ("dense-right", 0, 21.0), ("moe-in-ram", 1, 2.0)):
        conn.execute(
            "INSERT INTO lm_model (slug, hf_id, display_name, params_b, is_moe, category, raw_json) VALUES (?, ?, ?, 38, ?, 'chat', '{}')",
            (slug, slug, slug, moe),
        )
        conn.execute(
            "INSERT INTO lm_run (id, model_slug, rig_key, bits, tok_s_out, peak_vram_gb, created_at, raw_json) VALUES (?, ?, 'r', 4, 30, ?, '', '{}')",
            (slug, slug, peak),
        )
        conn.execute("INSERT INTO plausibility_flag (run_id, verdict, ceiling_tok_s, ratio, reason, computed_at) VALUES (?, 'ok', 0, 0, '', '')", (slug,))
    rows = {row["model_slug"]: (row["tok_s_out"], row["peak_vram_gb"]) for row in conn.execute(CELLS_SQL)}
    assert rows == {"dense-wrong": (30, None), "dense-right": (30, 21.0), "moe-in-ram": (30, 2.0)}
