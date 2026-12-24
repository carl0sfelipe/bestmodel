#!/usr/bin/env python3
"""Hourly look at what goes stale or breaks without anyone noticing.

Reads only public pages and the GitHub API. Prints the body of the
"Site watch" issue and, with --previous, the changes worth a comment.

    python infra/scripts/site_watch.py --out body.md --previous old-body.md --changes changes.md
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, NamedTuple

REPO_ROOT = Path(__file__).resolve().parents[2]
SITE = "https://www.bestmodel.run"
API = "https://api.bestmodel.run"
SNAPSHOT = "data/derived/stats.json"
PRODUCTION = "Production – bestmodel-next"
ICONS = {"ok": "🟢", "warn": "🟡", "alert": "🔴", "unknown": "⚪"}
STATE = re.compile(r"<!-- site-watch (\{.*\}) -->")


class Check(NamedTuple):
    name: str
    level: str
    detail: str


def fetch_json(url: str, attempts: int = 3, pause: float = 10.0) -> Any:
    headers = {"User-Agent": "bestmodel-site-watch"}
    token = os.environ.get("GH_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {token}"
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=20) as response:
                return json.load(response)
        except (OSError, ValueError):
            if attempt + 1 == attempts:
                raise
            time.sleep(pause)


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def graded(value: float, warn: float, alert: float) -> str:
    return "alert" if value > alert else "warn" if value > warn else "ok"


def snapshot_age(stats: dict, now: datetime) -> Check:
    days = (now - parse_time(stats["snapshotAt"])).days
    return Check("Snapshot age", graded(days, 10, 21), f"{days} days (warns above 10, alerts above 21)")


def flagged_share(stats: dict) -> Check:
    curation = stats.get("curation", {})
    impossible = curation.get("excludedImpossible", 0)
    flagged = curation.get("flaggedSuspicious", 0) + impossible
    share = flagged / max(1, stats["totals"]["runs"] + impossible)
    return Check("Runs flagged by plausibility", graded(share, 0.05, 0.10), f"{share:.1%} (warns above 5%, alerts above 10%)")


def site_matches_main(stats: dict, committed: dict) -> Check:
    if stats["snapshotAt"] == committed["snapshotAt"]:
        return Check("Site serves main's snapshot", "ok", f"{stats['totals']['runs']} runs")
    detail = f"site has {stats['snapshotAt'][:10]}, main has {committed['snapshotAt'][:10]}"
    return Check("Site serves main's snapshot", "warn", detail)


def pool_refresh(runs: list[dict], now: datetime) -> Check:
    name = "Pool refresh workflow"
    done = [run for run in runs if run["status"] == "completed"]
    if not done:
        return Check(name, "warn", "never ran")
    age = now - parse_time(done[0]["created_at"])
    failed = 0
    for run in done:
        if run["conclusion"] == "success":
            break
        failed += 1
    level = "alert" if failed >= 2 or age > timedelta(days=8) else "warn" if failed else "ok"
    return Check(name, level, f"last run {age.days} d ago, {failed} failed in a row")


def release_radar(runs: list[dict], now: datetime) -> Check:
    good = next((run for run in runs if run["conclusion"] == "success"), None)
    if good is None:
        return Check("Release radar", "alert", "no success in the last runs")
    hours = (now - parse_time(good["created_at"])).total_seconds() / 3600
    return Check("Release radar", graded(hours, 36, 72), f"last success {hours:.0f} h ago")


def main_ci(runs: list[dict], now: datetime) -> Check:
    done = [run for run in runs if run["status"] == "completed" and run["conclusion"] != "cancelled"]
    if not done:
        return Check("CI on main", "unknown", "no completed run")
    if done[0]["conclusion"] == "success":
        return Check("CI on main", "ok", "green")
    red_since = done[0]
    for run in done:
        if run["conclusion"] == "success":
            break
        red_since = run
    hours = (now - parse_time(red_since["created_at"])).total_seconds() / 3600
    return Check("CI on main", "alert" if hours > 24 else "warn", f"red for {hours:.0f} h")


def production_deploy(state: str | None, sha: str) -> Check:
    level = "alert" if state in {"failure", "error"} else "ok" if state in {"success", "inactive"} else "unknown"
    return Check("Production deploy (Vercel)", level, f"{state or 'no status'} at {sha[:7]}")


def new_claims(claims: list[dict], now: datetime) -> Check:
    if not claims:
        return Check("New claims", "warn", "none")
    times = [parse_time(claim["created_at"]) for claim in claims]
    last_day = sum(now - moment <= timedelta(days=1) for moment in times)
    quiet = (now - max(times)).days
    level = "alert" if last_day > 50 else "warn" if quiet >= 14 else "ok"
    return Check("New claims", level, f"{last_day} in 24 h, newest {quiet} d ago (warns at 14 d, alerts above 50 a day)")


def review_queue(directory: Path, now: datetime) -> Check | None:
    staging, decisions = directory / "staging.jsonl", directory / "decisions.jsonl"
    if not staging.exists():
        return None

    def rows(path: Path) -> list[dict]:
        return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []

    decided = {row.get("cell_id") for row in rows(decisions)}
    waiting = [row for row in rows(staging) if row["cell_id"] not in decided]
    dates = [parse_time(row["harvested_at"]) for row in waiting if row.get("harvested_at")]
    dates = [moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc) for moment in dates]
    oldest = (now - min(dates)).days if dates else 0
    level = "alert" if len(waiting) > 100 or oldest > 14 else "warn" if len(waiting) > 30 else "ok"
    return Check("Harvest review queue", level, f"{len(waiting)} waiting, oldest {oldest} d")


def guarded(name: str, build: Callable[[], Check | None], failure: str = "unknown") -> Check | None:
    """A source that does not answer becomes a line in the report, not a crash."""
    try:
        return build()
    except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
        return Check(name, failure, f"could not read: {type(error).__name__} {error}"[:160])


def collect(repo: str, now: datetime, fetch: Callable[[str], Any] = fetch_json) -> list[Check]:
    github = f"https://api.github.com/repos/{repo}"

    def runs(workflow: str) -> list[dict]:
        return fetch(f"{github}/actions/workflows/{workflow}/runs?branch=main&per_page=20")["workflow_runs"]

    def health() -> Check:
        answer = fetch(f"{API}/v1/health")
        return Check("API", "ok" if answer.get("status") == "ok" else "alert", f"build {answer.get('git_sha', '?')}")

    def deploy() -> Check:
        environment = urllib.parse.quote(PRODUCTION)
        latest = fetch(f"{github}/deployments?environment={environment}&per_page=1")[0]
        statuses = fetch(f"{github}/deployments/{latest['id']}/statuses?per_page=1")
        return production_deploy(statuses[0]["state"] if statuses else None, latest["sha"])

    checks = [guarded("API", health, "alert")]
    try:
        stats = fetch(f"{SITE}/{SNAPSHOT}")
        checks.append(Check("Site", "ok", "answers"))
    except (OSError, ValueError) as error:
        stats = None
        checks.append(Check("Site", "alert", f"no answer: {error}"[:160]))
    if stats:
        committed = json.loads((REPO_ROOT / "apps/web-next/public" / SNAPSHOT).read_text())
        checks += [
            guarded("Snapshot age", lambda: snapshot_age(stats, now)),
            guarded("Site serves main's snapshot", lambda: site_matches_main(stats, committed)),
            guarded("Runs flagged by plausibility", lambda: flagged_share(stats)),
        ]
    checks += [
        guarded("Production deploy (Vercel)", deploy),
        guarded("CI on main", lambda: main_ci(runs("ci.yml"), now)),
        guarded("Pool refresh workflow", lambda: pool_refresh(runs("pool-refresh.yml"), now)),
        guarded("Release radar", lambda: release_radar(runs("release-radar.yml"), now)),
        guarded("New claims", lambda: new_claims(fetch(f"{API}/v1/claims?sort=recent&limit=100"), now)),
        guarded("Harvest review queue", lambda: review_queue(REPO_ROOT / "data/harvest", now)),
    ]
    return [check for check in checks if check]


def render(checks: list[Check], now: datetime) -> str:
    rows = [f"| {ICONS[check.level]} | {check.name} | {check.detail.replace('|', '/')} |" for check in checks]
    state = json.dumps({check.name: check.level for check in checks}, ensure_ascii=False)
    head = ["| | Check | Now |", "|---|---|---|"]
    return "\n".join([*head, *rows, "", f"Updated {now:%F %H:%M} UTC.", "", f"<!-- site-watch {state} -->", ""])


def changes(checks: list[Check], previous_body: str) -> str:
    """Lines for a comment: entering red, or leaving it. Yellow stays in the table."""
    found = STATE.search(previous_body)
    before = json.loads(found.group(1)) if found else {}
    lines = []
    for check in checks:
        old = before.get(check.name)
        if check.level == "alert" and old != "alert":
            lines.append(f"{ICONS['alert']} **{check.name}**: {check.detail}")
        elif old == "alert" and check.level in {"ok", "warn"}:
            lines.append(f"{ICONS[check.level]} **{check.name}** is out of alert: {check.detail}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "carl0sfelipe/bestmodel"))
    parser.add_argument("--out", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--changes", type=Path)
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    checks = collect(args.repo, now)
    body = render(checks, now)
    print(body)
    if args.out:
        args.out.write_text(body, encoding="utf-8")
    if args.changes:
        previous = args.previous.read_text(encoding="utf-8") if args.previous and args.previous.exists() else ""
        args.changes.write_text(changes(checks, previous), encoding="utf-8")


if __name__ == "__main__":
    main()
