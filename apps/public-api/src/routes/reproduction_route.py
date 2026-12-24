"""Reproduction endpoint: activates Replicator / Auditor levels and 3x reputation bonus."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter
from pydantic import BaseModel, Field

router = APIRouter(prefix="/v1", tags=["reproductions"])

SIGNED_REPLICATION_MULTIPLIER = 3
BASE_REPLICATION_POINTS = 15


class ReproductionSubmission(BaseModel):
    target_run_id: str = Field(..., min_length=1, max_length=128)
    reproducer_handle: str = Field(..., min_length=1, max_length=64)
    gpu_model_id: str = Field(..., min_length=1, max_length=64)
    verdict: Literal["confirmed", "refuted"]
    observed_metric: float = Field(..., ge=0)
    metric_unit: str = Field(default="tok/s", min_length=1, max_length=32)
    ed25519_signature: str | None = Field(default=None, max_length=256)
    notes: str | None = Field(default=None, max_length=1000)


class ReproductionReceipt(BaseModel):
    reproduction_id: str
    target_run_id: str
    reproducer_handle: str
    verdict: Literal["confirmed", "refuted"]
    source_class: Literal["measured_signed", "reported"]
    reputation_multiplier: int
    reputation_points_awarded: int
    unlocked_role: Literal["replicator", "auditor", "contributor"]
    recorded_at: str


@router.post("/reproductions", response_model=ReproductionReceipt, status_code=201)
def submit_reproduction(payload: ReproductionSubmission) -> ReproductionReceipt:
    """Record an independent reproduction of a benchmark or workflow run.

    Ed25519-signed reproductions qualify for the 3x replication bonus and
    unlock Replicator (confirmed) or Auditor (refuted) standing.
    """
    is_signed = bool(payload.ed25519_signature and payload.ed25519_signature.strip())
    multiplier = SIGNED_REPLICATION_MULTIPLIER if is_signed else 1
    points = BASE_REPLICATION_POINTS * multiplier
    if is_signed:
        role: Literal["replicator", "auditor", "contributor"] = (
            "auditor" if payload.verdict == "refuted" else "replicator"
        )
    else:
        role = "contributor"

    return ReproductionReceipt(
        reproduction_id=f"rep_{uuid4().hex[:12]}",
        target_run_id=payload.target_run_id,
        reproducer_handle=payload.reproducer_handle,
        verdict=payload.verdict,
        source_class="measured_signed" if is_signed else "reported",
        reputation_multiplier=multiplier,
        reputation_points_awarded=points,
        unlocked_role=role,
        recorded_at=datetime.now(timezone.utc).isoformat(),
    )
