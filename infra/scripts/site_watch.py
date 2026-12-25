#!/usr/bin/env python3
"""Hourly look at what goes stale or breaks without anyone noticing.

Reads only public pages and the GitHub API. Prints the body of the
"Site watch" issue and, with --previous, the changes worth a comment.
With --after-deploy it checks production alone and exits 1 on any red.

    python infra/scripts/site_watch.py --out body.md --previous old-body.md --changes changes.md
    python infra/scripts/site_watch.py --after-deploy --expect-sha <commit>
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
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
CONSOLE = f"{SITE}/console"
SIGN_IN = {
    "github": ("Sign-in with GitHub", "https://github.com/login/oauth/authorize", None, "GITHUB"),
    "huggingface": ("Sign-in with Hugging Face", "https://huggingface.co/oauth/authorize", "openid profile", "HUGGINGFACE"),
}
# What goes into the API image (infra/docker/api.Dockerfile), minus its tests and docs.
API_SOURCES = (
    "packages/", "apps/public-api/", "apps/intake-worker/", "apps/web-next/public/data/derived/", "infra/migrations/",
    "infra/seed/", "infra/scripts/migrate.py", "infra/docker/api.Dockerfile", "pyproject.toml", "uv.lock",
)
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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def probe(url: str, attempts: int = 3, pause: float = 10.0) -> tuple[int, str]:
    """(status, Location) of a GET that stops at the first answer."""
    opener = urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(url, headers={"User-Agent": "bestmodel-site-watch"})
    for attempt in range(attempts):
        try:
            with opener.open(request, timeout=20) as response:
                return response.status, response.headers.get("Location", "")
        except urllib.error.HTTPError as answer:
            return answer.code, answer.headers.get("Location", "")
        except OSError:
            if attempt + 1 == attempts:
                raise
            time.sleep(pause)
    raise AssertionError("unreachable")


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


def sign_in(provider: str, status: int, location: str) -> Check:
    """Does "begin" send the visitor to the right provider page? Never quotes the state."""
    name, authorize, scope, prefix = SIGN_IN[provider]
    if status == 503:
        return Check(name, "alert", f"HTTP 503: not configured, set {prefix}_CLIENT_ID and {prefix}_CLIENT_SECRET on the API server")
    if status not in {302, 303, 307}:
        return Check(name, "alert", f"HTTP {status} instead of a redirect")
    target = urllib.parse.urlsplit(location)
    query = {key: values[0] for key, values in urllib.parse.parse_qs(target.query).items()}
    address = f"{target.scheme}://{target.netloc}{target.path}"
    problems = [
        text
        for wrong, text in (
            (address != authorize, f"goes to {address}"),
            (not query.get("client_id"), "no client_id"),
            (query.get("redirect_uri") != f"{API}/v1/auth/oauth/{provider}/callback", "wrong callback address"),
            (not query.get("state"), "no state"),
            (query.get("scope") != scope, "wrong scope"),
        )
        if wrong
    ]
    return Check(name, "alert" if problems else "ok", "; ".join(problems) or f"redirects to {target.netloc}")


def api_build(health: dict, expected: str, compare: Callable[[str], dict]) -> Check:
    """Is the API running the expected commit, or at least all of main's API code?"""
    name, sha = "API build", str(health.get("git_sha") or "")
    if not re.fullmatch(r"[0-9a-f]{7,40}", sha):
        return Check(name, "alert", f"reports no commit: {sha or 'empty'}")
    if expected:
        matches = expected.startswith(sha) or sha.startswith(expected)
        return Check(name, "ok" if matches else "alert", f"runs {sha[:12]}, expected {expected[:12]}")
    answer = compare(sha)
    if answer["status"] not in {"identical", "ahead"}:
        return Check(name, "alert", f"runs {sha[:12]}, which is not in main")
    pending = [
        row["filename"]
        for row in answer.get("files", [])
        if row["filename"].startswith(API_SOURCES) and "/tests/" not in row["filename"] and not row["filename"].endswith(".md")
    ]
    if pending:
        return Check(name, "warn", f"runs {sha[:12]}; {len(pending)} API files changed in main since")
    return Check(name, "ok", f"runs {sha[:12]}, no API change in main since")


def published_floor(stats: dict, previous: dict) -> Check:
    drops = [
        f"{key} fell from {previous['totals'][key]} to {stats['totals'].get(key)}"
        for key in ("runs", "models", "rigs")
        if stats["totals"].get(key, 0) < previous["totals"][key]
    ]
    totals = stats["totals"]
    detail = f"{totals.get('runs')} runs, {totals.get('models')} models, {totals.get('rigs')} rigs"
    return Check("Totals not below the last published", "alert" if drops else "ok", "; ".join(drops) or detail)


def previous_snapshot() -> dict:
    """The committed snapshot before main's. While a deploy is pending the site still serves it."""
    path = f"apps/web-next/public/{SNAPSHOT}"

    def git(*args: str) -> str:
        return subprocess.run(["git", "-C", str(REPO_ROOT), *args], check=True, capture_output=True, text=True).stdout

    commits = git("log", "-2", "--format=%H", "--", path).split()
    return json.loads(git("show", f"{commits[-1]}:{path}"))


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
    except (OSError, ValueError, KeyError, IndexError, TypeError, subprocess.SubprocessError) as error:
        return Check(name, failure, f"could not read: {type(error).__name__} {error}"[:160])


def collect(
    repo: str,
    now: datetime,
    fetch: Callable[[str], Any] = fetch_json,
    ask: Callable[[str], tuple[int, str]] = probe,
    after_deploy: bool = False,
    expected_sha: str = "",
) -> list[Check]:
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

    def begin(provider: str) -> Check:
        query = urllib.parse.urlencode({"redirect_uri": CONSOLE})
        return sign_in(provider, *ask(f"{API}/v1/auth/oauth/{provider}/begin?{query}"))

    def build() -> Check:
        return api_build(fetch(f"{API}/v1/health"), expected_sha, lambda sha: fetch(f"{github}/compare/{sha}...main"))

    checks = [
        guarded("API", health, "alert"),
        guarded("API build", build, "alert" if after_deploy else "unknown"),
        *(guarded(SIGN_IN[provider][0], lambda provider=provider: begin(provider), "alert") for provider in SIGN_IN),
    ]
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
            guarded("Totals not below the last published", lambda: published_floor(stats, previous_snapshot()), "alert"),
            guarded("Runs flagged by plausibility", lambda: flagged_share(stats)),
        ]
    if after_deploy:
        return [check for check in checks if check and check.name not in {"Snapshot age", "Runs flagged by plausibility"}]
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
    parser.add_argument("--after-deploy", action="store_true", help="production only; exit 1 on any red")
    parser.add_argument("--expect-sha", default="", help="commit the API must be running")
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    checks = collect(args.repo, now, after_deploy=args.after_deploy, expected_sha=args.expect_sha)
    body = render(checks, now)
    print(body)
    if args.out:
        args.out.write_text(body, encoding="utf-8")
    if args.changes:
        previous = args.previous.read_text(encoding="utf-8") if args.previous and args.previous.exists() else ""
        args.changes.write_text(changes(checks, previous), encoding="utf-8")
    if args.after_deploy and any(check.level == "alert" for check in checks):
        sys.exit(1)


if __name__ == "__main__":
    main()
