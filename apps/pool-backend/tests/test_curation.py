"""Curation of values no machine produces, on a real SQLite pool."""

import pytest

from src import derive_export
from src.db import connect, migrate
from src.plausibility import recompute_flags
from src.sync_pool import model_row_from_catalog, upsert_models, upsert_rigs, upsert_runs


def _run(run_id: str, model: str, **over) -> dict:
    row = {
        "id": run_id, "model_slug": model, "rig_key": "rig", "bits": 4, "quant": "Q4", "engine": "x",
        "tok_s_out": 50.0, "tok_s_prefill": None, "ttft_ms": None, "peak_vram_gb": None,
        "context_length": 4096, "batch_size": 1, "spec_decoding": 0, "mtp_enabled": 0,
        "concurrency": 1, "created_at": "2026-12-24", "raw_json": "{}",
    }
    return {**row, **over}


@pytest.fixture
def conn(tmp_path):
    conn = connect(str(tmp_path / "pool.sqlite3"))
    migrate(conn)
    models = [("a/Big-26B", 26), ("a/Tiny", 0.0001)]
    upsert_models(conn, [model_row_from_catalog({"hfId": h, "displayName": h, "params": p}) for h, p in models])
    upsert_rigs(conn, [{"key": "rig", "label": "Rig", "hw_class": "DISCRETE_GPU", "mem_gb": 24,
                        "gpu_count": 1, "bandwidth_gbs": 936.0}])
    return conn


def _verdicts(conn) -> dict[str, tuple[str, str]]:
    recompute_flags(conn)
    return {row[0]: (row[1], row[2]) for row in conn.execute("SELECT run_id, verdict, reason FROM plausibility_flag")}


def test_an_exemption_does_not_cover_an_impossible_single_stream(conn):
    upsert_runs(conn, [
        _run("absurd", "a-big-26b", tok_s_out=85_000_499.79, spec_decoding=1),
        _run("fast", "a-big-26b", tok_s_out=4778.5, spec_decoding=1),
        _run("batched", "a-big-26b", tok_s_out=60_000.0, batch_size=512),
        _run("toy", "a-tiny", tok_s_out=36_715.0, spec_decoding=1),
    ])
    verdicts = _verdicts(conn)
    assert verdicts["absurd"] == ("impossible", "absolute_ceiling")
    assert verdicts["fast"][0] == verdicts["batched"][0] == verdicts["toy"][0] == "exempt"


def test_a_vram_counter_that_saw_nothing_is_no_data(conn):
    upsert_runs(conn, [
        _run("blind", "a-big-26b", peak_vram_gb=0.01),
        _run("real", "a-big-26b", peak_vram_gb=17.0),
        _run("blind-only", "a-tiny", peak_vram_gb=0.01),
    ])
    recompute_flags(conn)
    vram = {cell["modelSlug"]: cell["peakVramGbMedian"] for cell in derive_export.build_cells(conn)}
    assert vram == {"a-big-26b": 17.0, "a-tiny": None}
