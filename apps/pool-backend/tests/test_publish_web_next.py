"""Publishing to the live site: size guard, no-op detection, first-party cells."""

import copy
import json

import pytest

from src import publish_web_next as pub
from src.first_party import REPO_ROOT, build_cells, load_manifest, load_runs, merge

PUBLIC = REPO_ROOT / "apps" / "web-next" / "public"


def _export() -> dict[str, dict]:
    """A small community-only export, shaped like out/derived."""
    stamp = "2026-12-24T00:00:00+00:00"
    rig = {"key": "rtx-3090-24gb", "label": "RTX 3090 24GB", "hwClass": "DISCRETE_GPU",
           "memGb": 24, "gpuCount": 1, "bandwidthGBs": 936.2, "runCount": 100}
    model = {"slug": "m", "hfId": "a/m", "displayName": "M", "category": "chat", "runCount": 100}
    cell = {"rigKey": rig["key"], "modelSlug": "m", "bits": 4, "n": 100, "tokSOutMedian": 50}
    return {
        "hardware": {"snapshotAt": stamp, "rigs": [rig]},
        "models": {"snapshotAt": stamp, "models": [model]},
        "pool": {"snapshotAt": stamp, "cells": [cell]},
        "stats": {
            "snapshotAt": stamp,
            "totals": {"runs": 100, "models": 1, "rigs": 1},
            "topRigs": [], "topModels": [],
            "curation": {"excludedImpossible": 0, "flaggedSuspicious": 0, "computedAt": stamp},
        },
    }


def _merged() -> dict[str, dict]:
    manifest = load_manifest()
    return merge(_export(), build_cells(load_runs(manifest)), manifest)


@pytest.mark.parametrize(
    ("old", "new", "blocked"),
    [
        (1000, 1000, False),
        (1000, 950, False),   # exactly -5%
        (1000, 949, True),
        (1000, 1600, False),  # exactly +60%
        (1000, 1601, True),
        (0, 5000, False),     # nothing to compare with
    ],
)
def test_size_guard_limits(old, new, blocked):
    assert (pub.size_guard(old, new) is not None) is blocked


def test_size_guard_yields_to_an_explicit_override():
    assert pub.size_guard(8246, 15000) is not None
    assert pub.size_guard(8246, 15000, allow_big_change=True) is None


def test_timestamps_alone_are_not_a_change():
    left, right = _merged(), _merged()
    for payload in right.values():
        payload["snapshotAt"] = "2027-01-01T00:00:00+00:00"
    right["stats"]["curation"]["computedAt"] = "2027-01-01T00:00:00+00:00"
    assert pub.same_content(left, right)
    right["pool"]["cells"][0]["n"] += 1
    assert not pub.same_content(left, right)


def test_first_party_cells_keep_their_measured_values():
    cells = {(cell["rigKey"], cell["modelSlug"]): cell for cell in build_cells(load_runs(load_manifest()))}
    expected = {
        ("rtx-3090-24gb", "sd-turbo"): ("imagesPerSec", 5.21, 9),
        ("rtx-3090-24gb", "sdxl-turbo"): ("imagesPerSec", 2.8, 7),
        ("rtx-3090-24gb", "stable-diffusion-v1-5"): ("imagesPerSec", 0.52, 7),
        ("rtx-3090-24gb", "animatediff-lightning-4step"): ("videoFramesPerSec", 4.57, 5),
        ("rtx-3090-24gb", "whisper-large-v3-turbo"): ("audioXReal", 39.22, 3),
        ("l4-24gb", "sd-turbo"): ("imagesPerSec", 6.09, 5),
        ("l4-24gb", "whisper-large-v3"): ("audioXReal", 4.82, 5),
    }
    assert set(cells) == set(expected)
    for key, (field, value, n) in expected.items():
        assert (cells[key][field], cells[key]["n"]) == (value, n), key


def test_the_live_snapshot_carries_every_first_party_cell():
    live = json.loads((PUBLIC / "data" / "derived" / "pool.json").read_text())["cells"]
    for cell in build_cells(load_runs(load_manifest())):
        assert cell in live, (cell["rigKey"], cell["modelSlug"])


def test_merge_counts_every_run_once_and_leaves_the_export_alone():
    export = _export()
    before = copy.deepcopy(export)
    manifest = load_manifest()
    cells = build_cells(load_runs(manifest))
    merged = merge(export, cells, manifest)
    assert export == before
    first_party = sum(cell["n"] for cell in cells)
    assert merged["stats"]["totals"]["runs"] == 100 + first_party
    assert merged["stats"]["totals"]["runs"] == sum(rig["runCount"] for rig in merged["hardware"]["rigs"])
    assert merged["stats"]["totals"]["models"] == len(merged["models"]["models"])


def test_llms_totals_follow_stats_and_a_missing_line_is_an_error():
    text = (PUBLIC / "llms.txt").read_text()
    stats = {"snapshotAt": "2027-02-03T00:00:00Z", "totals": {"runs": 11, "models": 22, "rigs": 33}}
    updated = pub.update_llms(text, stats)
    assert "stats.json, 2027-02-03)" in updated
    for line in ("- runs: 11", "- models: 22", "- rigs: 33"):
        assert line in updated.splitlines()
    with pytest.raises(ValueError):
        pub.update_llms(text.replace("- rigs: ", "- machines: "), stats)


def _site(tmp_path, monkeypatch, export: dict[str, dict]):
    """A throwaway site that already ships the merged export."""
    derived = tmp_path / "public" / "data" / "derived"
    derived.mkdir(parents=True)
    (tmp_path / "public" / "llms.txt").write_text((PUBLIC / "llms.txt").read_text())
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setattr(pub, "WEB_NEXT", tmp_path / "public")
    monkeypatch.setattr(pub, "EXPORT_DIR", out)
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "gh"))
    for name, payload in export.items():
        (out / f"{name}.json").write_text(json.dumps(payload))
    pub.write_snapshot(_merged(), tmp_path / "public")
    return derived, out


def test_a_second_run_without_new_data_changes_nothing(tmp_path, monkeypatch):
    export = _export()
    for payload in export.values():
        payload["snapshotAt"] = "2027-01-01T00:00:00+00:00"
    derived, _ = _site(tmp_path, monkeypatch, export)
    before = {path.name: path.read_bytes() for path in derived.iterdir()}
    assert pub.main([]) == 0
    assert {path.name: path.read_bytes() for path in derived.iterdir()} == before
    assert (tmp_path / "gh").read_text() == "changed=false\n"


def test_a_blocked_run_writes_nothing_until_it_is_allowed(tmp_path, monkeypatch):
    export = _export()
    export["hardware"]["rigs"][0]["runCount"] = 1000
    derived, _ = _site(tmp_path, monkeypatch, export)
    before = (derived / "pool.json").read_bytes(), (derived / "stats.json").read_bytes()
    assert pub.main([]) == pub.EXIT_BLOCKED
    assert ((derived / "pool.json").read_bytes(), (derived / "stats.json").read_bytes()) == before
    assert pub.main(["--allow-big-change"]) == 0
    assert (derived / "stats.json").read_bytes() != before[1]


def test_a_refresh_waiting_for_a_merge_is_not_committed_twice(tmp_path, monkeypatch):
    export = _export()
    export["hardware"]["rigs"][0]["runCount"] = 110
    derived, _ = _site(tmp_path, monkeypatch, export)
    pending = tmp_path / "pending"
    pending.mkdir()
    manifest = load_manifest()
    for name, payload in merge(export, build_cells(load_runs(manifest)), manifest).items():
        (pending / f"{name}.json").write_text(json.dumps(payload))
    assert pub.main(["--also-compare", str(pending)]) == 0
    assert (tmp_path / "gh").read_text() == "changed=false\n"
