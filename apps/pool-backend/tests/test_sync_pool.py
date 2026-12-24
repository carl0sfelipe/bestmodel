"""Sync details that decide which runs survive curation."""

import httpx
import pytest

from src import sync_pool
from src.db import connect, migrate
from src.import_local_runs import import_sqlite, load_bundles


@pytest.mark.parametrize(
    ("name", "active"),
    [
        ("unsloth/Qwen3.6-35B-A3B-GGUF", 3.0),
        ("LiquidAI/LFM2.5-8B-A1B", 1.0),
        ("x/Thing-26B-A4.5B-it", 4.5),
        ("Qwen/Qwen3.8-27B", None),
        ("x/Model-8B-A100B", None),   # "active" above the total is not a MoE size
        ("x/Model-7B-Alpaca", None),
        ("google/gemma-4-E4B", None),
    ],
)
def test_active_params_come_only_from_an_explicit_name(name, active):
    assert sync_pool.active_params_from_name(name) == active


def test_a_moe_listed_as_dense_is_corrected_and_stated_values_win():
    raw = {"hfId": "a/M-35B-A3B", "displayName": "M", "params": 35, "isMoE": False, "activeParams": None}
    row = sync_pool.model_row_from_catalog(raw)
    assert (row["is_moe"], row["active_params_b"]) == (1, 3.0)
    row = sync_pool.model_row_from_catalog({**raw, "isMoE": True, "activeParams": 3.6})
    assert row["active_params_b"] == 3.6
    dense = sync_pool.model_row_from_catalog({**raw, "hfId": "a/M-27B"})
    assert (dense["is_moe"], dense["active_params_b"]) == (0, None)


def test_a_dropped_connection_is_retried_at_most_three_times(monkeypatch):
    monkeypatch.setattr(sync_pool, "RETRY_BACKOFF_S", 0)
    calls = []

    def flaky(request):
        calls.append(request.url.path)
        if len(calls) < 3:
            raise httpx.ReadTimeout("slow", request=request)
        return httpx.Response(200, json=[])

    with httpx.Client(transport=httpx.MockTransport(flaky)) as client:
        assert sync_pool._get_json(client, "/models") == []
    assert len(calls) == 3

    def dead(request):
        calls.append(request.url.path)
        raise httpx.ConnectError("down", request=request)

    calls.clear()
    with httpx.Client(transport=httpx.MockTransport(dead)) as client, pytest.raises(RuntimeError):
        sync_pool._get_json(client, "/models")
    assert len(calls) == 3


def test_a_bundle_brings_the_models_the_pool_has_never_seen(tmp_path, monkeypatch):
    monkeypatch.setenv("BESTMODEL_POOL_DB", str(tmp_path / "pool.sqlite3"))
    conn = connect()
    migrate(conn)
    conn.close()
    anchors = [bundle for bundle in load_bundles() if bundle["source"].startswith("cloud-anchors")]
    assert import_sqlite(anchors) == 9
    assert import_sqlite(anchors) == 9  # upsert: same ids, no duplicates
    conn = connect()
    assert conn.execute("SELECT COUNT(*) FROM lm_run").fetchone()[0] == 9
