"""Best model per intent and VRAM (S49, contract hq/contracts/model-pick-v1).

Reads the published pool snapshot (apps/web-next/public/data/derived, the one the site shows) and the intent
catalog. Ranking: confidence, then pool eval score, then speed. Pool cells are community reports, so a cell is never labelled
``measured``: that class is reserved for signed runs. An intent with no cell
answers ``picks: []`` and ``confidence_floor: "no data yet"``; nothing is
invented to fill it.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

CONTRACT = "model-pick-v1"
DEFAULT_LIMIT = 5
MAX_LIMIT = 20

# Contract intent name -> intent-catalog id.
INTENTS = {
    "chat": "chat",
    "code": "code",
    "image.generate": "image",
    "vision": "vision",
    "audio": "audio",
    "video.generate": "video",
}

CONFIDENCE_ORDER = ("measured", "reported", "extrapolated", "formula", "no data yet")

# The same bar the site uses to call a cell well supported (MIN_RUNS_MEASURED).
MIN_EVALS = 3
# Sources whose numbers may be shown as reported. Signed runs live in the leaderboard.
REPORTED_SOURCES = frozenset({"community_reported", "owner_measured"})
_PRECISION_BITS = {"fp16": 16, "bf16": 16, "fp8": 8, "int8": 8, "nf4": 4, "int4": 4}

_REPO_ROOT = Path(__file__).resolve().parents[4]
_SNAPSHOT_DIR = _REPO_ROOT / "apps" / "web-next" / "public" / "data" / "derived"
_CATALOG = _REPO_ROOT / "packages" / "intent-catalog" / "catalog.json"

# Catalog metric field -> (pool cell field, contract metric name).
_CELL_METRICS = {
    "tokSOutMedian": ("tokSOutMedian", "decode_tok_s"),
    "imagesPerSec": ("imagesPerSec", "images_per_s"),
    "audioXReal": ("audioXReal", "audio_x_realtime"),
    "videoFramesPerSec": ("videoFramesPerSec", "video_frames_per_s"),
}

# Q2 (owner, 2026-10-08): 8 concurrent requests in v1. A cell carries it only
# when 8 slots were measured: aggregate decode and the peak VRAM at 8 slots
# (KV cache grows with slots, so the 1-slot peak does not prove it fits).
_C8_FIELDS = {"tokSOutMedian": ("tokSOutC8Median", "peakVramGbC8Median")}
CONCURRENCY = 8


class PickError(ValueError):
    """Invalid request; the message lists the valid values."""


def snapshot_dir() -> Path:
    return Path(os.environ.get("BESTMODEL_POOL_SNAPSHOT_DIR") or _SNAPSHOT_DIR)


def catalog_path() -> Path:
    return Path(os.environ.get("BESTMODEL_INTENT_CATALOG") or _CATALOG)


def _read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def pick_models(intent: str, vram_gib: float, gpu: str, limit: int | None = None) -> dict[str, Any]:
    if intent not in INTENTS:
        raise PickError(f"unknown intent {intent!r}; valid: {sorted(INTENTS)}")
    if vram_gib <= 0:
        raise PickError("vram_gib must be > 0")
    directory = snapshot_dir()
    pool = _read(directory / "pool.json")
    rigs = {row["key"]: row for row in _read(directory / "hardware.json")["rigs"]}
    if gpu not in rigs:
        raise PickError(f"unknown gpu {gpu!r}; use a rig key from /hardware?as=agent, e.g. 'rtx-3090-24gb'")
    category = INTENTS[intent]
    intent_row = next(row for row in _read(catalog_path())["intents"] if row["id"] == category)
    models = {row["slug"]: row for row in _read(directory / "models.json")["models"]}
    picks = _picks(pool["cells"], models, category, intent_row["metric"], vram_gib, rigs[gpu])
    safe_limit = max(1, min(limit or DEFAULT_LIMIT, MAX_LIMIT))
    body: dict[str, Any] = {
        "contract": CONTRACT,
        "intent": intent,
        "gpu": gpu,
        "vram_gib": vram_gib,
        "snapshot_at": pool["snapshotAt"],
        "picks": picks[:safe_limit],
    }
    if not picks:
        body["confidence_floor"] = "no data yet"
    return body


def _does(model: dict[str, Any], category: str) -> bool:
    """A model that chats and reads images is stored as chat, with ``vision``."""
    if category == "vision":
        return bool(model.get("vision")) or model.get("category") == "vision"
    return model.get("category") == category and not model.get("ocrOnly")


def _picks(cells, models, category, metric, vram_gib, rig) -> list[dict[str, Any]]:
    mapping = _CELL_METRICS.get(metric["field"])
    if mapping is None:
        # The snapshot carries no cell field for this metric yet.
        return []
    cell_field, metric_name = mapping
    picks, unknown_peak = [], []
    for cell in cells:
        model = models.get(cell["modelSlug"])
        if cell["rigKey"] != rig["key"] or model is None or not _does(model, category):
            continue
        peak = cell.get("peakVramGbMedian", cell.get("peakVramGb"))
        value = cell.get(cell_field)
        if value is None or (peak is not None and peak > vram_gib):
            continue
        # The run finished on this rig, so with all of its memory it fits, even
        # when nobody wrote the peak down. With less memory the fit is unknown.
        if peak is None and (rig.get("memGb") is None or vram_gib < rig["memGb"]):
            continue
        pick = _pick(cell, model, peak, metric_name, value)
        pick["perf_concurrency_8"] = _perf_c8(cell, metric["field"], metric_name, vram_gib, pick["confidence"])
        (unknown_peak if peak is None else picks).append(pick)
    # A known peak always answers first; the others only when there is none.
    return sorted(picks or unknown_peak, key=_rank)


def _rank(pick: dict[str, Any]) -> tuple[Any, ...]:
    # Best = most trustworthy, then highest pool eval score, then fastest. One
    # lucky evaluation does not beat several: a score counts in full from
    # MIN_EVALS on, comes after those below it, and no score comes last.
    score, evals = pick["quality"]["eval_score"], pick["quality"]["n_evals"] or 0
    support = 2 if score is None else 0 if evals >= MIN_EVALS else 1
    return (CONFIDENCE_ORDER.index(pick["confidence"]), support, -(score or 0.0), -pick["perf"]["value"])


def _pick(cell, model, peak, metric_name, value) -> dict[str, Any]:
    return {
        "model_id": model["slug"],
        "hf_repo": model.get("hfId"),
        "quant": None,
        "bits": cell.get("bits") or _PRECISION_BITS.get(cell.get("precision") or ""),
        "runtime": (cell.get("engines") or [None])[0],
        "vram_peak_gib": peak,
        "perf": {"metric": metric_name, "value": value, "concurrency": 1},
        "quality": _quality(model),
        "confidence": _confidence(model),
        "evidence": {
            "n_runs": cell["n"],
            "source_class": model.get("sourceClass"),
            "source": f"/m/{model['slug']}?as=agent",
        },
    }


def _perf_c8(cell, metric_field, metric_name, vram_gib, confidence) -> dict[str, Any]:
    out: dict[str, Any] = {"metric": metric_name, "value": None, "concurrency": CONCURRENCY,
                           "vram_peak_gib": None, "confidence": "no data yet"}
    fields = _C8_FIELDS.get(metric_field)
    if fields is None:
        return out
    value, peak = cell.get(fields[0]), cell.get(fields[1])
    # Without the 8-slot peak there is no proof it fits; over budget is not offered.
    if value is None or peak is None or peak > vram_gib:
        return out
    return out | {"value": value, "vram_peak_gib": peak, "confidence": confidence}


def _quality(model: dict[str, Any]) -> dict[str, Any]:
    score = model.get("evalScore") or {}
    return {"eval_score": score.get("score"), "n_evals": score.get("count")}


def _confidence(model: dict[str, Any]) -> str:
    # Only community reports reach the snapshot today; signed runs live in the
    # leaderboard. Anything unrecognized is downgraded, never promoted.
    return "reported" if model.get("sourceClass") in REPORTED_SOURCES else "no data yet"
