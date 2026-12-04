"""Release radar behaviours, offline: the Hub listing is a fixture, the catalog is the real one."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

import release_radar as rr

NOW = datetime(2026, 12, 4, tzinfo=timezone.utc)
CATALOG = json.loads(rr.CATALOG.read_text())


def hub(id_, created="2026-11-20T00:00:00.000Z", likes=100, trending=10.0, tags=()):
    return {"id": id_, "createdAt": created, "likes": likes, "downloads": 5, "trendingScore": trending,
            "tags": list(tags)}


LISTINGS = {
    "text-to-image": [
        hub("inclusionAI/Ming-Image-0.2-Design", trending=196, tags=["license:mit"]),
        hub("MiniMaxAI/MiniMax-H3-Image", trending=24, tags=["license:other", "base_model:MiniMaxAI/MiniMax-H3"]),
        hub("Comfy-Org/MiniMax-H3-Image", trending=28, tags=["base_model:MiniMaxAI/MiniMax-H3-Image"]),
        hub("black-forest-labs/FLUX.1-dev", created="2024-07-31T00:00:00.000Z", likes=16000, trending=33),
        hub("someone/tiny-test", likes=3, trending=50),
        hub("fan/Qwen3.5-9B-MiniMax-H3-Image-Hybrid", trending=99),
        hub("black-forest-labs/FLUX.1-dev-Controlnet-Union", trending=40),
        hub("fan/flux.1-dev-anime-merge", trending=45),
        hub("copycat/MiniMaxH3Image", likes=30, trending=44),
    ],
    "text-generation": [
        hub("Qwen/Qwen4-35B-A3B", trending=90, tags=["license:apache-2.0"]),
        hub("Qwen/Qwen4-35B-A3B-FP8", trending=20, tags=["base_model:quantized:Qwen/Qwen4-35B-A3B"]),
        hub("Amazon-FMR/Ergo", trending=70), hub("Amazon-FMR/Ergo-bf16", trending=30),
        hub("Qwen/Qwen4-Coder-30B", trending=40),
        hub("unsloth/Qwen4-35B-A3B-GGUF", trending=80, tags=["base_model:quantized:Qwen/Qwen4-35B-A3B"]),
    ],
}


SEARCHES = {"coder": [hub("deepseek-ai/DeepSeek-Coder-V4-Lite", trending=60, tags=["license:mit"])]}


def fake_fetch(tag, sort, limit, search=None):
    return SEARCHES.get(search, []) if search else LISTINGS.get(tag, [])


def run(previous=None, pool=()):
    return rr.scan(CATALOG, list(pool), previous or {}, fetch=fake_fetch, now=NOW)


def repos(report, intent):
    return [r["repo"] for r in report["intents"][intent]]


def test_every_catalog_intent_is_mapped_or_skipped_on_purpose():
    for row in CATALOG["intents"]:
        assert row["id"] in rr.PIPELINE_TAGS or row["id"] in rr.SKIPPED_INTENTS, row["id"]


def test_keeps_fresh_originals_ranked_by_trending():
    assert repos(run(), "image") == ["inclusionAI/Ming-Image-0.2-Design", "MiniMaxAI/MiniMax-H3-Image"]


def test_repacks_old_models_and_noise_are_left_out():
    image = repos(run(), "image")
    assert "Comfy-Org/MiniMax-H3-Image" not in image          # another org's repack
    assert "black-forest-labs/FLUX.1-dev" not in image        # outside the window
    assert "someone/tiny-test" not in image                   # below min likes
    assert "fan/Qwen3.5-9B-MiniMax-H3-Image-Hybrid" not in image  # named after another org's release
    assert "black-forest-labs/FLUX.1-dev-Controlnet-Union" not in image  # adapter
    assert "fan/flux.1-dev-anime-merge" not in image  # remix of an OLD release (outside the window)
    assert "copycat/MiniMaxH3Image" not in image      # same name, other org, fewer likes


def test_shared_tags_are_split_by_the_catalog_classify():
    report = run()
    assert repos(report, "code") == ["deepseek-ai/DeepSeek-Coder-V4-Lite", "Qwen/Qwen4-Coder-30B"]
    assert repos(report, "chat") == ["Qwen/Qwen4-35B-A3B", "Amazon-FMR/Ergo"]  # same-org variants folded
    assert "unsloth/Qwen4-35B-A3B-GGUF" not in repos(report, "chat")


def test_first_seen_survives_and_only_unseen_repos_are_new():
    first = run()
    assert all(r["new"] for r in first["intents"]["image"])
    later = rr.scan(CATALOG, [], first, fetch=fake_fetch, now=datetime(2026, 12, 5, tzinfo=timezone.utc))
    ming = later["intents"]["image"][0]
    assert ming["new"] is False and ming["first_seen"] == first["generated_at"]
    assert rr.new_count(later) == 0


def test_pool_coverage_matches_quantized_pool_entries():
    report = run(pool=[{"hfId": "unsloth/Qwen4-35B-A3B-GGUF"}])
    assert report["intents"]["chat"][0]["in_pool"] is True
    assert report["intents"]["image"][0]["in_pool"] is False


def test_the_3d_editor_intent_is_reported_as_skipped_with_a_reason():
    assert "Forma" in run()["skipped"]["3d-editor"]


def test_an_unmapped_intent_fails_loudly():
    catalog = {"intents": [*CATALOG["intents"], {"id": "smell", "classify": None}]}
    with pytest.raises(KeyError, match="smell"):
        rr.scan(catalog, [], {}, fetch=fake_fetch, now=NOW)


def test_markdown_flags_new_rows_and_says_it_is_not_a_measurement():
    text = rr.render_markdown(run())
    assert "not a measurement" in text
    assert "🆕 | [inclusionAI/Ming-Image-0.2-Design]" in text


def test_model_key_strips_org_and_quant_suffixes():
    assert rr.model_key("unsloth/Qwen4-35B-A3B-GGUF") == rr.model_key("Qwen/Qwen4-35B-A3B")
    assert rr.model_key("x/Model-7B-Q4_K_M") == "model-7b"


def test_cli_writes_json_and_markdown(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(rr, "hub_fetch", fake_fetch)
    pool = tmp_path / "models.json"
    pool.write_text(json.dumps({"models": []}))
    assert rr.main(["--out", str(tmp_path / "out"), "--pool", str(pool)]) == 0
    assert json.loads((tmp_path / "out/radar.json").read_text())["intents"]["image"]
    assert (tmp_path / "out/RADAR.md").read_text().startswith("# Release radar")
