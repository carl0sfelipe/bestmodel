"""Run-claim creation with frozen prior snapshot (S15)."""

from __future__ import annotations

import uuid
from typing import Any

from src.dependencies.database_session_provider import DatabaseSession, DuplicateSourceClaim
from src.services.auth_common import AuthError, hours_ago_iso, utcnow_iso
from src.services.claim_view import claim_view
from src.services.compute_claim_prior import compute_claim_prior


class DuplicateClaim(AuthError):
    """409 that names the claim already made from the same source."""

    def __init__(self, existing_claim_id: str) -> None:
        super().__init__(409, "this source already has a claim for the same model, quantization and GPU")
        self.existing_claim_id = existing_claim_id


def create_run_claim(
    session: DatabaseSession,
    caller: dict,
    payload: dict[str, Any],
) -> dict[str, Any]:
    from src.services.rate_limit_policy import claim_limit_for

    # before the limit: a repeat writes nothing, so it answers 409 even when
    # the account has no claims left today
    _reject_duplicate_source(session, payload)

    reputation = session.fetch_reputation_by_user(caller["id"])
    tier = reputation["tier"] if reputation else "L0"
    limit = claim_limit_for(caller["handle"], tier)
    used = session.count_claims_since(caller["id"], hours_ago_iso(24))
    if used >= limit:
        raise AuthError(
            429,
            f"claim limit reached ({limit} per 24h at {tier}); "
            "verified runs raise your ceiling",
        )

    metrics = payload.get("claimed_metrics") or {}
    if "decode_tok_s" not in metrics:
        raise AuthError(400, "claimed_metrics must include decode_tok_s")
    _reject_non_positive(metrics)

    model = session.fetch_model_by_id(payload["model_release_id"])
    if model is None:
        raise AuthError(404, f"unknown model_release_id: {payload['model_release_id']}")

    rig_id = None
    if payload.get("rig_slug"):
        rig = session.find_rig_by_slug(payload["rig_slug"])
        if rig is None or rig["owner_id"] != caller["id"]:
            raise AuthError(404, f"rig not found for this account: {payload['rig_slug']}")
        rig_id = rig["id"]

    if payload.get("quantization_profile_id"):
        quant = session.fetch_quantization_profile_by_id(payload["quantization_profile_id"])
        if quant is None:
            raise AuthError(404, "unknown quantization_profile_id")
    # both are foreign keys: unchecked, a typo became a 500 at insert time
    if payload.get("gpu_model_id") and session.fetch_gpu_by_id(payload["gpu_model_id"]) is None:
        raise AuthError(404, f"unknown gpu_model_id: {payload['gpu_model_id']}")
    if payload.get("inference_runtime_id") and (
        session.fetch_runtime_by_id(payload["inference_runtime_id"]) is None
    ):
        raise AuthError(404, f"unknown inference_runtime_id: {payload['inference_runtime_id']}")

    prior = compute_claim_prior(
        session,
        payload["model_release_id"],
        payload.get("quantization_profile_id"),
        payload.get("gpu_model_id"),
        payload.get("context_tokens"),
    )

    now = utcnow_iso()
    record = {
        "id": str(uuid.uuid4()),
        "claimant_id": caller["id"],
        "rig_id": rig_id,
        "model_release_id": payload["model_release_id"],
        "quantization_profile_id": payload.get("quantization_profile_id"),
        "inference_runtime_id": payload.get("inference_runtime_id"),
        "gpu_model_id": payload.get("gpu_model_id"),
        "context_tokens": payload.get("context_tokens"),
        "claimed_metrics": metrics,
        "note": payload.get("note"),
        "source_url": payload.get("source_url"),
        "status": "open",
        "prior_snapshot": prior,
        "created_at": now,
        "updated_at": now,
    }
    try:
        session.insert_run_claim(record)
    except DuplicateSourceClaim:
        # two identical posts raced past the check above; the index decided
        _reject_duplicate_source(session, payload)
        raise
    session.commit()
    return claim_view(record, votes=[])


def _reject_duplicate_source(session: DatabaseSession, payload: dict[str, Any]) -> None:
    if not payload.get("source_url"):
        return
    existing = session.find_run_claim_by_source(
        payload["source_url"],
        payload["model_release_id"],
        payload.get("quantization_profile_id"),
        payload.get("gpu_model_id"),
    )
    if existing is not None:
        raise DuplicateClaim(str(existing["id"]))


def _reject_non_positive(metrics: dict) -> None:
    for key, value in metrics.items():
        if isinstance(value, (int, float)) and value <= 0:
            raise AuthError(400, f"claimed metric {key} must be positive")
