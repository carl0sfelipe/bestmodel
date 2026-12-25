"""What the published snapshot may say about memory, bandwidth and scores."""

import json

import pytest

from src import derive_export
from src.sync_pool import seed_bandwidth


@pytest.mark.parametrize(
    ("name", "bandwidth"),
    [
        ("RTX 3090", 936.2),
        ("RTX 5070", 672),
        ("RTX 5070 Ti", 896),
        ("RTX 4070 Ti Super", None),  # not in the table, and not a RTX 4070
        ("M4 Max", 546),
        ("M4 Ultra", None),
        ("RTX PRO 6000 Blackwell Max-Q Workstation Edition", 1792),
        ("RTX PRO 6000 Blackwell Server Edition", 1597),
        ("RX 7900 XT", None),
        ("RTX 3090 Laptop", None),
        ("T400", None),
    ],
)
def test_bandwidth_belongs_to_that_exact_card(name, bandwidth):
    assert seed_bandwidth({"match_name": name, "gpu_count": 1}, "DISCRETE_GPU") == bandwidth


def test_eval_score_says_how_many_evaluations():
    raw = json.dumps({"evalScore": {"score": 0.8, "count": 3, "quant": "Q4", "mixedQuants": True}})
    assert derive_export.eval_score(0.8, raw) == {"score": 0.8, "count": 3, "quant": "Q4", "mixedQuants": True}
    assert derive_export.eval_score(0.8, json.dumps({"evalScore": 0.8}))["count"] is None
    assert derive_export.eval_score(None, raw) is None


@pytest.mark.parametrize(
    ("category", "hf_id", "tag", "expected"),
    [
        ("chat", "a/Sees", "image-text-to-text", {"vision": True}),
        ("chat", "a/Vision-in-the-name", "text-generation", {}),
        ("chat", "a/Untagged", None, {}),
        ("audio", "a/Speech", "any-to-any", {}),
        ("chat", "baidu/Unlimited-OCR", "image-text-to-text", {"vision": True, "ocrOnly": True}),
        ("chat", "a/Mediocre-7B", "text-generation", {}),
    ],
)
def test_abilities_come_from_the_tag_and_not_from_the_name(category, hf_id, tag, expected):
    assert derive_export.abilities(category, hf_id, json.dumps({"pipelineTag": tag})) == expected
