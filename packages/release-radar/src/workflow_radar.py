"""Workflow & open-weights radar for ComfyUI templates and primary model orgs.

Synchronizes:
1. Priority Hugging Face orgs (Comfy-Org, Wan-AI, Lightricks, meituan-longcat, Kijai)
   with a binary verification stamp: open_weights_verified vs closed_api_only.
2. Recent commits from Comfy-Org/workflow_templates so new executable workflows
   enter the validation queue automatically.

Stdlib only; network fetchers are injectable for deterministic unit tests.
"""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any

PRIORITY_HF_ORGS: tuple[str, ...] = (
    "Comfy-Org",
    "Wan-AI",
    "Lightricks",
    "meituan-longcat",
    "Kijai",
)
WORKFLOW_TEMPLATES_REPO = "Comfy-Org/workflow_templates"
WEIGHT_EXTENSIONS = (".safetensors", ".gguf", ".bin", ".pt", ".ckpt", ".onnx")


@dataclass
class VerifiedWeightRecord:
    repo_id: str
    org: str
    verification_status: str  # "open_weights_verified" | "closed_api_only"
    weight_files: list[str]
    likes: int
    downloads: int
    checked_at: str


@dataclass
class WorkflowTemplateCommit:
    sha: str
    message: str
    committed_at: str
    url: str


def _get_json(url: str) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "bestmodel-workflow-radar"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def classify_open_weights(siblings: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """Binary verification: a repo is open_weights_verified iff it hosts real weight files."""
    weights = [
        s["rfilename"]
        for s in siblings
        if isinstance(s.get("rfilename"), str)
        and s["rfilename"].lower().endswith(WEIGHT_EXTENSIONS)
    ]
    status = "open_weights_verified" if weights else "closed_api_only"
    return status, weights[:10]


def scan_priority_orgs(
    orgs: tuple[str, ...] = PRIORITY_HF_ORGS,
    limit_per_org: int = 10,
    fetcher: Callable[[str], Any] = _get_json,
) -> list[VerifiedWeightRecord]:
    now = datetime.now(timezone.utc).isoformat()
    records: list[VerifiedWeightRecord] = []
    for org in orgs:
        url = (
            "https://huggingface.co/api/models?"
            + urllib.parse.urlencode(
                [
                    ("author", org),
                    ("sort", "lastModified"),
                    ("direction", "-1"),
                    ("limit", str(limit_per_org)),
                    ("expand[]", "siblings"),
                    ("expand[]", "likes"),
                    ("expand[]", "downloads"),
                ]
            )
        )
        items = fetcher(url)
        if not isinstance(items, list):
            continue
        for item in items:
            repo_id = item.get("id") or item.get("modelId")
            if not repo_id:
                continue
            status, weight_files = classify_open_weights(item.get("siblings") or [])
            records.append(
                VerifiedWeightRecord(
                    repo_id=repo_id,
                    org=org,
                    verification_status=status,
                    weight_files=weight_files,
                    likes=int(item.get("likes") or 0),
                    downloads=int(item.get("downloads") or 0),
                    checked_at=now,
                )
            )
    return records


def fetch_workflow_template_commits(
    repo: str = WORKFLOW_TEMPLATES_REPO,
    limit: int = 15,
    fetcher: Callable[[str], Any] = _get_json,
) -> list[WorkflowTemplateCommit]:
    url = f"https://api.github.com/repos/{repo}/commits?per_page={limit}"
    commits = fetcher(url)
    if not isinstance(commits, list):
        return []
    out: list[WorkflowTemplateCommit] = []
    for c in commits:
        commit_obj = c.get("commit") or {}
        author_obj = commit_obj.get("author") or {}
        out.append(
            WorkflowTemplateCommit(
                sha=str(c.get("sha") or "")[:12],
                message=str(commit_obj.get("message") or "").splitlines()[0],
                committed_at=str(author_obj.get("date") or ""),
                url=str(c.get("html_url") or ""),
            )
        )
    return out


def build_workflow_radar_snapshot(
    fetcher: Callable[[str], Any] = _get_json,
) -> dict[str, Any]:
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "verified_weights": [asdict(r) for r in scan_priority_orgs(fetcher=fetcher)],
        "workflow_templates": [asdict(c) for c in fetch_workflow_template_commits(fetcher=fetcher)],
    }
