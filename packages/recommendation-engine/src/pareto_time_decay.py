"""Pareto frontier + time-decay SOTA ranking for multi-modal and LLM runs.

Combines:
- Honesty basis weight (measured_signed > measured > reported)
- Quality-vs-speed trade-off (Pareto frontier detection)
- Modality-aware half-life time decay (90d for visual/avatar/audio, 180d for LLMs)
"""

from __future__ import annotations

import math
from typing import Any

HONESTY_WEIGHTS: dict[str, float] = {
    "measured_signed": 1.0,
    "measured": 0.92,
    "reported": 0.72,
    "extrapolated": 0.45,
    "formula": 0.25,
}

HALF_LIFE_DAYS: dict[str, float] = {
    "llm": 180.0,
    "chat": 180.0,
    "code": 180.0,
    "video": 90.0,
    "avatar_lipsync": 90.0,
    "image": 90.0,
    "audio": 90.0,
    "music": 90.0,
    "3d": 90.0,
}


def time_decay_factor(age_days: float, modality: str = "llm") -> float:
    """Exponential half-life decay in (0, 1]. Newer runs retain full weight."""
    clamped_age = max(0.0, float(age_days))
    half_life = HALF_LIFE_DAYS.get(modality.lower(), 180.0)
    return math.pow(0.5, clamped_age / half_life)


def mark_pareto_frontier(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Mark candidates that are non-dominated on (quality_score, speed_score)."""
    annotated = [dict(c) for c in candidates]
    for i, a in enumerate(annotated):
        aq = float(a.get("quality_score") or 0.0)
        aspeed = float(a.get("speed_score") or 0.0)
        dominated = False
        for j, b in enumerate(annotated):
            if i == j:
                continue
            bq = float(b.get("quality_score") or 0.0)
            bspeed = float(b.get("speed_score") or 0.0)
            if (bq >= aq and bspeed >= aspeed) and (bq > aq or bspeed > aspeed):
                dominated = True
                break
        a["is_pareto_optimal"] = not dominated
    return annotated


def pareto_frontier_rank(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rank candidates by honesty * (quality + speed) * time_decay + Pareto bonus."""
    annotated = mark_pareto_frontier(candidates)
    for item in annotated:
        basis = str(item.get("source_class") or item.get("basis") or "reported").lower()
        honesty = HONESTY_WEIGHTS.get(basis, 0.5)
        quality = max(0.0, min(1.0, float(item.get("quality_score") or 0.0) / 100.0))
        speed = max(0.0, min(1.0, float(item.get("speed_score") or 0.0) / 100.0))
        decay = time_decay_factor(
            float(item.get("age_days") or 0.0),
            str(item.get("modality") or "llm"),
        )
        pareto_bonus = 1.08 if item.get("is_pareto_optimal") else 1.0
        item["freshness_factor"] = round(decay, 4)
        item["sota_score"] = round(
            honesty * (0.55 * quality + 0.45 * speed) * (0.4 + 0.6 * decay) * pareto_bonus * 100.0,
            4,
        )
    annotated.sort(key=lambda x: x["sota_score"], reverse=True)
    return annotated
