"""Multi-modal workflow run schema: promotes ComfyUI / multi-model graphs to first-class runs.

Unlike single-model LLM runs that measure decode tok/s, visual/audio/avatar SOTA
pipelines are reproducible directed graphs (e.g., Character LoRA + TTS + INT8
lip-sync + upscaler) with modality-specific metrics.
"""

from __future__ import annotations

import hashlib
import json
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field, field_validator


class WorkflowModality(str, Enum):
    LLM = "llm"
    AVATAR_LIPSYNC = "avatar_lipsync"
    VIDEO = "video"
    IMAGE = "image"
    AUDIO = "audio"
    MUSIC = "music"
    THREE_D = "3d"


class WeightVerificationStatus(str, Enum):
    OPEN_WEIGHTS_VERIFIED = "open_weights_verified"
    CLOSED_API_ONLY = "closed_api_only"
    UNVERIFIED = "unverified"


class WorkflowWeightRef(BaseModel):
    """Single checkpoint, LoRA, VAE, or encoder referenced inside a workflow graph."""

    repo_id: str = Field(..., min_length=1, max_length=200)
    filename: str | None = Field(default=None, max_length=256)
    sha256: str | None = Field(default=None, max_length=64)
    role: str = Field(default="checkpoint", max_length=64)
    quantization: str | None = Field(default=None, max_length=64)
    verification_status: WeightVerificationStatus = WeightVerificationStatus.UNVERIFIED


class WorkflowMetrics(BaseModel):
    """Modality-aware performance metrics so non-LLM runs never show 'no decode metric'."""

    # LLM
    decode_tok_s: float | None = Field(default=None, ge=0)
    prefill_tok_s: float | None = Field(default=None, ge=0)
    ttft_ms: float | None = Field(default=None, ge=0)
    context_tokens: int | None = Field(default=None, ge=0)

    # Avatar & Lip-Sync
    sec_per_sec_video: float | None = Field(default=None, ge=0)
    fps: float | None = Field(default=None, ge=0)

    # Video (T2V / I2V / V2V)
    sec_per_step: float | None = Field(default=None, ge=0)
    total_steps: int | None = Field(default=None, ge=1)
    duration_frames: int | None = Field(default=None, ge=1)
    attention_backend: str | None = Field(default=None, max_length=64)

    # Image & Editing
    sec_per_image: float | None = Field(default=None, ge=0)
    resolution: str | None = Field(default=None, max_length=32)
    cfg_scale: float | None = Field(default=None, ge=0)

    # Shared hardware telemetry
    peak_vram_mib: int | None = Field(default=None, ge=0)
    ram_offload_mib: int | None = Field(default=None, ge=0)


class WorkflowRun(BaseModel):
    """First-class multi-modal workflow run with reproducible ComfyUI graph hash."""

    workflow_id: str = Field(..., min_length=1, max_length=128)
    modality: WorkflowModality
    task: str = Field(..., min_length=1, max_length=64)
    gpu_model_id: str = Field(..., min_length=1, max_length=64)
    graph_json_sha256: str = Field(..., min_length=64, max_length=64)
    weights: list[WorkflowWeightRef] = Field(default_factory=list)
    metrics: WorkflowMetrics
    quality_score: float | None = Field(default=None, ge=0, le=100)
    source_url: str | None = Field(default=None, max_length=500)
    ed25519_signature: str | None = Field(default=None, max_length=256)

    @field_validator("graph_json_sha256")
    @classmethod
    def validate_sha256_hex(cls, value: str) -> str:
        lowered = value.lower()
        if any(ch not in "0123456789abcdef" for ch in lowered):
            raise ValueError("graph_json_sha256 must be a 64-character lowercase hex digest")
        return lowered

    @staticmethod
    def hash_workflow_graph(graph: dict[str, Any]) -> str:
        """Compute canonical SHA-256 digest of a ComfyUI workflow JSON graph."""
        canonical = json.dumps(graph, sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(canonical).hexdigest()
