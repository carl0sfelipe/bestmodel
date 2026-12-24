"""First-party multimodal cells: raw run logs -> cells merged into a snapshot.

The localmaxxing pool only knows tok/s. Our own image, video and audio runs
used to be appended to the web-next JSONs by one-off scripts, so any fresh
export silently dropped them. They are now rebuilt from the raw logs listed in
``first-party/manifest.json`` every time a snapshot is published.

Pure stdlib and no network: the same logs always give the same cells.
"""

from __future__ import annotations

import copy
import json
import statistics
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
MANIFEST = REPO_ROOT / "apps" / "pool-backend" / "first-party" / "manifest.json"
METRIC_FIELDS = ("imagesPerSec", "audioXReal", "videoFramesPerSec")


def load_manifest(path: Path = MANIFEST) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def load_runs(manifest: dict[str, Any], root: Path = REPO_ROOT) -> list[dict[str, Any]]:
    """Multimodal runs of every source, minus the exclusions the manifest explains."""
    excluded_models = {row["modelSlug"] for row in manifest.get("exclude", [])}
    excluded_tags = {row["tag"] for row in manifest.get("excludeTags", [])}
    runs = []
    for source in manifest["sources"]:
        for line in (root / source["path"]).read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            run = json.loads(line)
            slug = run.get("modelSlug") or run.get("pipeline")
            if run.get("kind") == "text" or slug in excluded_models or run.get("tag") in excluded_tags:
                continue
            runs.append({**run, "modelSlug": slug})
    return runs


def _metric_field(run: dict[str, Any]) -> str:
    for field in METRIC_FIELDS:
        if run.get(field) is not None:
            return field
    raise ValueError(f"first-party run without a metric: {run}")


def _median(runs: list[dict[str, Any]], field: str) -> float | None:
    values = [run[field] for run in runs if run.get(field) is not None]
    return round(statistics.median(values), 2) if values else None


def build_cells(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One cell per rig x model x recipe; the median over its n runs."""
    groups: dict[tuple, list[dict[str, Any]]] = {}
    for run in runs:
        key = tuple(
            run.get(field)
            for field in ("rigKey", "modelSlug", "category", "precision", "steps", "resolution", "durationS")
        )
        groups.setdefault(key, []).append(run)
    cells = []
    for group in groups.values():
        first = group[0]
        metric = _metric_field(first)
        cell = {
            "rigKey": first["rigKey"],
            "modelSlug": first["modelSlug"],
            "category": first["category"],
            "pipeline": first["pipeline"],
            "precision": first.get("precision"),
            metric: _median(group, metric),
            "peakVramGb": _median(group, "peakVramGb"),
            "n": len(group),
            "measuredAt": max(run["ts"] for run in group),
            "hw": first["hw"],
            "steps": first.get("steps"),
            "resolution": first.get("resolution"),
            "durationS": first.get("durationS"),
        }
        # an unmeasured field is absent, never null: absent reads as "no data"
        cells.append({field: value for field, value in cell.items() if value is not None})
    cells.sort(key=lambda cell: (cell["rigKey"], cell["modelSlug"], cell["category"]))
    return cells


def merge(
    payloads: dict[str, dict], cells: list[dict[str, Any]], manifest: dict[str, Any]
) -> dict[str, dict]:
    """Return new payloads with the cells, their models and their run counts."""
    merged = copy.deepcopy(payloads)
    rigs = {rig["key"]: rig for rig in merged["hardware"]["rigs"]}
    models = {model["slug"]: model for model in merged["models"]["models"]}
    rig_meta = {rig["key"]: rig for rig in manifest["rigs"]}
    model_meta = {model["slug"]: model for model in manifest["models"]}

    for cell in cells:
        rig_key, slug = cell["rigKey"], cell["modelSlug"]
        if rig_key not in rigs:
            if rig_key not in rig_meta:
                raise ValueError(f"rig {rig_key!r} is in neither the pool nor the manifest")
            rigs[rig_key] = {**rig_meta[rig_key], "runCount": 0}
            merged["hardware"]["rigs"].append(rigs[rig_key])
        if slug not in models:
            if slug not in model_meta:
                raise ValueError(f"model {slug!r} is in neither the pool nor the manifest")
            models[slug] = {**model_meta[slug], "sourceClass": "owner_measured", "runCount": 0}
            merged["models"]["models"].append(models[slug])
        rigs[rig_key]["runCount"] += cell["n"]
        models[slug]["runCount"] += cell["n"]
        merged["pool"]["cells"].append(cell)

    merged["hardware"]["rigs"].sort(key=lambda rig: (-rig["runCount"], rig["key"]))
    merged["models"]["models"].sort(key=lambda model: (-model["runCount"], model["slug"]))
    merged["pool"]["cells"].sort(
        key=lambda cell: (cell["rigKey"], cell["modelSlug"], cell.get("bits") or 0, cell.get("category") or "")
    )
    ranked_rigs, ranked_models = merged["hardware"]["rigs"], merged["models"]["models"]
    merged["stats"]["totals"] = {
        "runs": sum(rig["runCount"] for rig in ranked_rigs),
        "models": len(ranked_models),
        "rigs": len(ranked_rigs),
    }
    merged["stats"]["topRigs"] = [
        {field: rig[field] for field in ("key", "label", "runCount")} for rig in ranked_rigs[:8]
    ]
    merged["stats"]["topModels"] = [
        {field: model[field] for field in ("slug", "displayName", "runCount")} for model in ranked_models[:10]
    ]
    merged["stats"]["firstParty"] = {"cells": len(cells), "runs": sum(cell["n"] for cell in cells)}
    return merged
