#!/usr/bin/env python3
"""Review queue for runs found on the internet: add, list, approve, reject.

    uv run python infra/scripts/review_harvest.py add data/harvest/fixtures/post.json
    uv run python infra/scripts/review_harvest.py queue
    uv run python infra/scripts/review_harvest.py approve <cell_id> --reviewer carlos [--model ID]
    uv run python infra/scripts/review_harvest.py reject <cell_id> --reviewer carlos

Nothing here talks to the API; publish_harvested_claims.py does.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "packages" / "harvester" / "src"))

from harvester import SourceMutated, harvest  # noqa: E402
from review_queue import load_decisions  # noqa: E402

HARVEST_DIR = REPO_ROOT / "data" / "harvest"


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def pending(directory: Path) -> list[dict]:
    decisions = directory / "decisions.jsonl"
    decided = {row.get("cell_id") for row in load_decisions(decisions)} if decisions.exists() else set()
    return [cell for cell in load_jsonl(directory / "staging.jsonl") if cell["cell_id"] not in decided]


def decide(directory: Path, prefix: str, decision: str, reviewer: str, model: str | None = None) -> dict:
    matches = [cell for cell in pending(directory) if cell["cell_id"].startswith(prefix)]
    if len(matches) != 1:
        raise ValueError(f"{prefix!r} matches {len(matches)} pending cells; use a longer id from `queue`")
    record = {
        "cell_id": matches[0]["cell_id"],
        "decision": decision,
        "reviewer": reviewer,
        "decided_at": date.today().isoformat(),
    }
    if decision == "approved":
        record["binding"] = {"model_release_id": model or matches[0]["model_release_id"]}
    with (directory / "decisions.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record) + "\n")
    return record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dir", type=Path, default=HARVEST_DIR)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("add").add_argument("fixture", type=Path)
    commands.add_parser("queue")
    for name in ("approve", "reject"):
        command = commands.add_parser(name)
        command.add_argument("cell_id", help="full id or an unambiguous prefix")
        command.add_argument("--reviewer", required=True)
        if name == "approve":
            command.add_argument("--model", help="catalog id, when the staged one is not it")
    args = parser.parse_args(argv)
    args.dir.mkdir(parents=True, exist_ok=True)

    try:
        if args.command == "add":
            result = harvest(args.fixture, args.dir / "staging.jsonl")
            print(f"added {result.added}, already staged {result.skipped}")
        elif args.command == "queue":
            cells = pending(args.dir)
            for cell in cells:
                quant = cell.get("quantization_profile_id", "quant not stated")
                print(f"{cell['cell_id'][:8]}  {cell['value']:g} {cell['unit']}  "
                      f"{cell['model_release_id']} · {quant} · {cell['gpu_model_id']}\n          {cell['source_url']}")
            print(f"{len(cells)} pending")
        else:
            decision = "approved" if args.command == "approve" else "rejected"
            record = decide(args.dir, args.cell_id, decision, args.reviewer, getattr(args, "model", None))
            print(f"{decision}: {record['cell_id']}")
    except (ValueError, SourceMutated) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
