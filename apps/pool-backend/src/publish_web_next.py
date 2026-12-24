"""Publish a fresh export to the live site: guard, merge, write, report.

Runs after ``scripts/sync-all.sh``. Reads ``out/derived``, merges the
first-party multimodal cells (see ``first_party.py``), refuses a suspicious
change in size, and writes the four JSONs plus the totals quoted in llms.txt.

    uv run python -m src.publish_web_next [--allow-big-change]
        [--also-compare DIR] [--summary FILE] [--check-only]

Exit codes: 0 done (or nothing new), 3 blocked by the size guard.
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Any

from src.first_party import REPO_ROOT, build_cells, load_manifest, load_runs, merge

EXPORT_DIR = REPO_ROOT / "apps" / "pool-backend" / "out" / "derived"
WEB_NEXT = REPO_ROOT / "apps" / "web-next" / "public"
NAMES = ("hardware", "models", "pool", "stats")
MAX_DROP = 0.05
MAX_GROWTH = 0.60
WARN_DROP = 0.02
EXIT_BLOCKED = 3


def read_snapshot(directory: Path) -> dict[str, dict]:
    return {name: json.loads((directory / f"{name}.json").read_text(encoding="utf-8")) for name in NAMES}


def size_guard(old_runs: int, new_runs: int, allow_big_change: bool = False) -> str | None:
    """Reason to block, or None. Limits are exclusive: exactly 5% down passes."""
    if allow_big_change or old_runs <= 0:
        return None
    change = (new_runs - old_runs) / old_runs
    if change < -MAX_DROP:
        return f"runs fell {-change:.1%} ({old_runs} -> {new_runs}); the limit is {MAX_DROP:.0%}"
    if change > MAX_GROWTH:
        return f"runs grew {change:.1%} ({old_runs} -> {new_runs}); the limit is {MAX_GROWTH:.0%}"
    return None


def same_content(left: dict[str, dict], right: dict[str, dict]) -> bool:
    """Equal data. Timestamps say when we looked, not what we found."""

    def data(payloads: dict[str, dict]) -> dict[str, dict]:
        kept = {name: {k: v for k, v in payloads[name].items() if k != "snapshotAt"} for name in NAMES}
        kept["stats"]["curation"] = {
            key: value
            for key, value in (kept["stats"].get("curation") or {}).items()
            if key != "computedAt"
        }
        return kept

    return data(left) == data(right)


def update_llms(text: str, stats: dict[str, Any]) -> str:
    """Rewrite the snapshot heading and its three totals; fail if one is missing."""
    totals = stats["totals"]
    replacements = [
        (r"(?m)^(## Snapshot totals \(.*?, )\d{4}-\d{2}-\d{2}(\))$", rf"\g<1>{stats['snapshotAt'][:10]}\g<2>"),
        *((rf"(?m)^(- {name}: )\d+$", rf"\g<1>{totals[name]}") for name in ("runs", "models", "rigs")),
    ]
    for pattern, replacement in replacements:
        text, count = re.subn(pattern, replacement, text)
        if count != 1:
            raise ValueError(f"llms.txt: expected exactly one match for {pattern!r}, found {count}")
    return text


def flagged_share(stats: dict[str, Any]) -> tuple[int, int, float]:
    curation = stats.get("curation") or {}
    suspicious = curation.get("flaggedSuspicious", 0)
    impossible = curation.get("excludedImpossible", 0)
    checked = stats["totals"]["runs"] + impossible
    return suspicious, impossible, (suspicious + impossible) / checked if checked else 0.0


def summary(old: dict[str, Any], new: dict[str, Any], state: str, blocked: str | None) -> str:
    lines = [f"**{state}** · snapshot {new['snapshotAt'][:10]} (site: {old['snapshotAt'][:10]})", ""]
    if blocked:
        lines += [
            f"> [!CAUTION]\n> Blocked: {blocked}. Nothing was published. If the change is real, run the "
            "workflow by hand with `allow_big_change`.",
            "",
        ]
    lines += ["| | site | new | change |", "|---|---:|---:|---:|"]
    for name in ("runs", "models", "rigs"):
        before, after = old["totals"][name], new["totals"][name]
        share = f" ({(after - before) / before:+.1%})" if before else ""
        lines.append(f"| {name} | {before:,} | {after:,} | {after - before:+,}{share} |")
    suspicious, impossible, share = flagged_share(new)
    lines += ["", f"Plausibility: {suspicious} suspicious, {impossible} impossible and left out ({share:.1%} of runs)."]
    if share > 0.10:
        lines.append("**Alert:** more than 10% of runs are flagged.")
    elif share > 0.05:
        lines.append("**Warning:** more than 5% of runs are flagged.")
    drop = (old["totals"]["runs"] - new["totals"]["runs"]) / max(old["totals"]["runs"], 1)
    if not blocked and drop > WARN_DROP:
        lines.append(f"**Warning:** the pool lost {drop:.1%} of its runs.")
    return "\n".join(lines) + "\n"


def write_snapshot(payloads: dict[str, dict], public_dir: Path) -> None:
    for name in NAMES:
        text = json.dumps(payloads[name], ensure_ascii=False, indent=1) + "\n"
        (public_dir / "data" / "derived" / f"{name}.json").write_text(text, encoding="utf-8")
    llms = public_dir / "llms.txt"
    llms.write_text(update_llms(llms.read_text(encoding="utf-8"), payloads["stats"]), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--allow-big-change", action="store_true")
    parser.add_argument("--also-compare", type=Path, help="derived/ of a refresh that still waits for a merge")
    parser.add_argument("--summary", type=Path)
    parser.add_argument("--check-only", action="store_true", help="report without writing the site files")
    args = parser.parse_args(argv)

    manifest = load_manifest()
    current = read_snapshot(WEB_NEXT / "data" / "derived")
    fresh = merge(read_snapshot(EXPORT_DIR), build_cells(load_runs(manifest)), manifest)

    blocked = size_guard(
        current["stats"]["totals"]["runs"], fresh["stats"]["totals"]["runs"], args.allow_big_change
    )
    pending = args.also_compare and args.also_compare.is_dir() and same_content(read_snapshot(args.also_compare), fresh)
    if blocked:
        state = "blocked"
    elif same_content(current, fresh):
        state = "no new data"
    elif pending:
        state = "already waiting for a merge"
    else:
        state = "changed"
        if not args.check_only:
            write_snapshot(fresh, WEB_NEXT)

    report = summary(current["stats"], fresh["stats"], state, blocked)
    print(report)
    if args.summary:
        args.summary.write_text(report, encoding="utf-8")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"changed={'true' if state == 'changed' else 'false'}\n")
    return EXIT_BLOCKED if blocked else 0


if __name__ == "__main__":
    raise SystemExit(main())
