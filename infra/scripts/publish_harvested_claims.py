#!/usr/bin/env python3
"""Publish approved harvested cells as claims that link to their source.

    uv run python infra/scripts/publish_harvested_claims.py --dry-run
    CAPTURE_BOT_TOKEN=... uv run python infra/scripts/publish_harvested_claims.py

Only cells approved with review_harvest.py are sent. A claim is `reported`:
nothing here can make it measured. Repeating a run is safe, because the API
answers 409 for a source it already has. Models outside the catalog are never
sent; they are listed in catalog-missing.jsonl.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))

from review_harvest import HARVEST_DIR, load_decisions, load_jsonl  # noqa: E402

DEFAULT_API = "https://api.bestmodel.run"
OPTIONAL_FIELDS = ("quantization_profile_id", "inference_runtime_id", "context_tokens")

#: (method, path, body) -> (status, parsed body)
Request = Callable[[str, str, "dict | None"], "tuple[int, Any]"]


def http_request(api: str, token: str | None) -> Request:
    def send(method: str, path: str, body: dict | None = None) -> tuple[int, Any]:
        headers = {"Content-Type": "application/json", "User-Agent": "bestmodel-capture/0.1"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(api.rstrip("/") + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as exc:
            try:
                return exc.code, json.load(exc)
            except json.JSONDecodeError:
                return exc.code, {"detail": exc.reason}

    return send


def approved_cells(directory: Path) -> list[tuple[dict, dict]]:
    decisions_path = directory / "decisions.jsonl"
    decisions = load_decisions(decisions_path) if decisions_path.exists() else []
    approved = {row["cell_id"]: row for row in decisions if row.get("cell_id") and row["decision"] == "approved"}
    return [
        (cell, approved[cell["cell_id"]])
        for cell in load_jsonl(directory / "staging.jsonl")
        if cell["cell_id"] in approved
    ]


def claim_payload(cell: dict, decision: dict) -> dict[str, Any]:
    binding = decision["binding"]
    payload = {
        "model_release_id": binding["model_release_id"],
        "gpu_model_id": cell["gpu_model_id"],
        "claimed_metrics": {"decode_tok_s": cell["value"]},
        "source_url": cell["source_url"],
        "note": f"Found at the linked source on {cell['harvested_at']}; not measured by us.",
    }
    for field in OPTIONAL_FIELDS:
        value = binding.get(field, cell.get(field))
        if value is not None:
            payload[field] = value
    return payload


def record_missing(directory: Path, cell: dict, model: str) -> None:
    path = directory / "catalog-missing.jsonl"
    if any(row["cell_id"] == cell["cell_id"] for row in load_jsonl(path)):
        return
    row = {"slug": model.removeprefix("model-"), "cell_id": cell["cell_id"], "source_url": cell["source_url"]}
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(row) + "\n")


def publish(directory: Path, request: Request, dry_run: bool) -> tuple[dict[str, int], bool]:
    """Send every approved cell. Returns the counts and whether all went well."""
    counts = dict.fromkeys(("created", "already there", "not in catalog", "unsupported metric", "refused", "left for later"), 0)
    status, catalog = request("GET", "/v1/model-releases", None)
    if status != 200:
        raise RuntimeError(f"could not read the catalog: HTTP {status}")
    known = {item["id"] for item in catalog["items"]}

    ok = True
    cells = approved_cells(directory)
    for index, (cell, decision) in enumerate(cells):
        name = f"{cell['cell_id'][:8]} {decision['binding']['model_release_id']}"
        if cell["metric"] != "decode_tok_s":
            counts["unsupported metric"] += 1
            print(f"skip    {name}: claims carry decode_tok_s, this is {cell['metric']}")
            continue
        payload = claim_payload(cell, decision)
        if payload["model_release_id"] not in known:
            counts["not in catalog"] += 1
            print(f"catalog {name}: not in the catalog")
            if not dry_run:
                record_missing(directory, cell, payload["model_release_id"])
            continue
        if dry_run:
            print(f"would send {json.dumps(payload)}")
            continue
        status, body = request("POST", "/v1/claims", payload)
        if status == 200:
            counts["created"] += 1
            print(f"created {name}: {body['id']}")
        elif status == 409:
            counts["already there"] += 1
        elif status == 429:
            counts["left for later"] = len(cells) - index
            print(f"daily limit reached: {body.get('detail')}")
            break
        else:
            ok = False
            counts["refused"] += 1
            print(f"refused {name}: HTTP {status} {body.get('detail')}")
            if status in (401, 403):
                break
    return counts, ok


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="show what would be sent; write nothing")
    parser.add_argument("--api", default=os.environ.get("BESTMODEL_API", DEFAULT_API))
    parser.add_argument("--dir", type=Path, default=HARVEST_DIR)
    args = parser.parse_args()
    token = os.environ.get("CAPTURE_BOT_TOKEN")
    if not token and not args.dry_run:
        print("CAPTURE_BOT_TOKEN is not set (use --dry-run to look without sending)", file=sys.stderr)
        return 2
    # a dry run only reads the public catalog, so the token stays home
    counts, ok = publish(args.dir, http_request(args.api, None if args.dry_run else token), args.dry_run)
    print(" · ".join(f"{name} {count}" for name, count in counts.items() if count) or "nothing approved to send")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
