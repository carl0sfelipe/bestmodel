"""Thresholds and noise rules of infra/scripts/site_watch.py."""

from __future__ import annotations

import importlib.util
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "infra/scripts/site_watch.py"
_spec = importlib.util.spec_from_file_location("site_watch", SCRIPT)
watch = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(watch)

NOW = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)


def _ago(**delta) -> str:
    return (NOW - timedelta(**delta)).isoformat()


def _run(conclusion: str, **delta) -> dict:
    return {"status": "completed", "conclusion": conclusion, "created_at": _ago(**delta)}


@pytest.mark.parametrize(("days", "level"), [(10, "ok"), (11, "warn"), (21, "warn"), (22, "alert")])
def test_snapshot_age(days, level):
    assert watch.snapshot_age({"snapshotAt": _ago(days=days)}, NOW).level == level


@pytest.mark.parametrize(
    ("runs", "level"),
    [
        ([], "warn"),
        ([_run("success", days=1)], "ok"),
        ([_run("failure", days=1), _run("success", days=2)], "warn"),
        ([_run("failure", days=1), _run("failure", days=2)], "alert"),
        ([_run("success", days=9)], "alert"),
    ],
)
def test_pool_refresh(runs, level):
    assert watch.pool_refresh(runs, NOW).level == level


def test_ci_is_dated_from_the_first_red_run():
    runs = [_run("failure", hours=1), _run("failure", hours=30), _run("success", hours=40)]
    assert watch.main_ci(runs, NOW) == ("CI on main", "alert", "red for 30 h")
    assert watch.main_ci([_run("failure", hours=1), _run("success", hours=30)], NOW).level == "warn"


@pytest.mark.parametrize(("hours", "level"), [(30, "ok"), (40, "warn"), (80, "alert")])
def test_release_radar(hours, level):
    assert watch.release_radar([_run("failure", hours=1), _run("success", hours=hours)], NOW).level == level


def test_new_claims():
    assert watch.new_claims([{"created_at": _ago(hours=1)}] * 51, NOW).level == "alert"
    assert watch.new_claims([{"created_at": _ago(days=15)}], NOW).level == "warn"
    assert watch.new_claims([{"created_at": _ago(days=2)}], NOW).level == "ok"


def test_review_queue_counts_only_undecided_cells(tmp_path):
    assert watch.review_queue(tmp_path, NOW) is None
    cells = [{"cell_id": str(n), "harvested_at": _ago(days=1)} for n in range(32)]
    (tmp_path / "staging.jsonl").write_text("\n".join(map(json.dumps, cells)))
    assert watch.review_queue(tmp_path, NOW).level == "warn"
    (tmp_path / "decisions.jsonl").write_text("\n".join(json.dumps({"cell_id": str(n)}) for n in range(5)))
    assert watch.review_queue(tmp_path, NOW).detail.startswith("27 waiting")


def test_only_entering_or_leaving_red_is_worth_a_comment():
    red, yellow = watch.Check("API", "alert", "down"), watch.Check("New claims", "warn", "none")
    first = watch.render([red, yellow], NOW)
    assert watch.changes([red, yellow], "") == "🔴 **API**: down"
    assert watch.changes([red, yellow], first) == ""
    assert "out of alert" in watch.changes([red._replace(level="ok")], first)
    # losing sight of a check is not a recovery
    assert watch.changes([red._replace(level="unknown")], first) == ""


def test_an_outage_is_reported_and_never_crashes_the_watch():
    def offline(url):
        raise OSError("no route")

    levels = {check.name: check.level for check in watch.collect("o/r", NOW, offline)}
    assert levels["API"] == levels["Site"] == "alert"
    assert levels["CI on main"] == "unknown"
