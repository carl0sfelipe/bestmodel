"""Release radar: new open-weight model releases per intent, from the Hugging Face Hub API.

For every intent in packages/intent-catalog/catalog.json the radar asks the Hub for the
trending and the newest repos under the intent's pipeline tags, keeps original releases
(a repo whose base model belongs to another org is a repack, quant or fine-tune), marks
what the measured pool already covers and remembers when each repo was first seen, so a
daily run can say what is new since the last one.

Honesty: the radar is a discovery list, never a measurement. It carries Hub signals
(likes, downloads, trending score, license tag) and nothing it did not read.

Run:  python packages/release-radar/src/release_radar.py --out data/release-radar
Stdlib only; the network call is one urllib wrapper, injected in tests.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

HUB_API = "https://huggingface.co/api/models"
EXPAND = ("createdAt", "likes", "downloads", "trendingScore", "tags")
REPO_ROOT = Path(__file__).resolve().parents[3]
CATALOG = REPO_ROOT / "packages/intent-catalog/catalog.json"
POOL_MODELS = REPO_ROOT / "apps/web-next/public/data/derived/models.json"

# Hub pipeline tags per catalog intent. A new intent must be added here or to
# SKIPPED_INTENTS: tests fail until it is (the radar never silently ignores one).
PIPELINE_TAGS: dict[str, tuple[str, ...]] = {
    "chat": ("text-generation",),
    "code": ("text-generation",),
    "image": ("text-to-image",),
    "audio": ("automatic-speech-recognition", "text-to-speech"),
    "music": ("text-to-audio",),
    "video": ("text-to-video", "image-to-video", "image-text-to-video"),
    "image-to-3d": ("image-to-3d",),
    "vision": ("image-text-to-text",),
}
# Extra Hub full-text searches (on top of the tag listings) for intents drowned in a shared tag.
SEARCH_TERMS: dict[str, tuple[str, ...]] = {
    "code": ("coder", "code"),
}
# Adapters and add-ons ride on a release; they are not one.
ADAPTER = re.compile(r"lora|controlnet|ip-?adapter", re.I)
SKIPPED_INTENTS: dict[str, str] = {
    "3d-editor": "an agent driving a 3D tool (Forma); releases are tools, not model weights",
}
QUANT_SUFFIX = re.compile(
    r"[-_.](gguf|awq|gptq|exl[23]|mlx|bf16|fp16|fp8|fp4|mxfp[48]|nvfp4|int[48]|w[48]a(8|16)|bnb|[0-9.]+bpw|q[2-8](_[a-z0-9]+)*)$",
    re.I)


@dataclass
class Settings:
    window_days: int = 120      # a release older than this is not "new"
    min_likes: int = 20         # below this a fresh repo is noise
    per_query: int = 100        # Hub page size per (tag, sort)
    top_per_intent: int = 15    # rows kept per intent in the report


@dataclass
class Release:
    repo: str
    intent: str
    created_at: str
    likes: int
    downloads: int
    trending: float
    license: str | None
    pipeline_tags: list[str] = field(default_factory=list)
    in_pool: bool = False
    first_seen: str = ""
    new: bool = False


def hub_fetch(tag: str, sort: str, limit: int, search: str | None = None) -> list[dict[str, Any]]:
    """One Hub listing: GET /api/models?pipeline_tag=..&sort=..&direction=-1[&search=..]."""
    query = [("pipeline_tag", tag), ("sort", sort), ("direction", "-1"), ("limit", str(limit))]
    if search:
        query.append(("search", search))
    query += [("expand[]", e) for e in EXPAND]
    request = urllib.request.Request(f"{HUB_API}?{urllib.parse.urlencode(query)}",
                                     headers={"User-Agent": "bestmodel-release-radar"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def license_of(tags: Iterable[str]) -> str | None:
    return next((t.split(":", 1)[1] for t in tags if t.startswith("license:")), None)


def is_original(repo: str, tags: Iterable[str]) -> bool:
    """A repo whose base model lives under another org is a derivative (repack, quant, fine-tune)."""
    org = repo.split("/", 1)[0].lower()
    bases = [t.rsplit(":", 1)[-1] for t in tags if t.startswith("base_model:")]
    return all(base.split("/", 1)[0].lower() == org for base in bases)


def matches_intent(intent: str, repo: str, classify: str | None, rows: dict[str, str | None]) -> bool:
    """Shared tags (code vs chat) are split by the catalog's own classify regex."""
    name = repo.split("/", 1)[-1]
    if classify:
        return re.search(classify, name, re.I) is not None
    siblings = [c for other, c in rows.items() if other != intent and c and set(PIPELINE_TAGS.get(other, ())) & set(PIPELINE_TAGS[intent])]
    return not any(re.search(c, name, re.I) for c in siblings)


def model_key(repo: str) -> str:
    """Comparable name: no org, no quant suffix, lowercase."""
    name = repo.split("/", 1)[-1].lower()
    while QUANT_SUFFIX.search(name):
        name = QUANT_SUFFIX.sub("", name)
    return name


def pool_keys(pool_models: Iterable[dict[str, Any]]) -> set[str]:
    return {model_key(m["hfId"]) for m in pool_models if m.get("hfId")}


def fresh(created_at: str, now: datetime, window_days: int) -> bool:
    try:
        created = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return False
    return now - created <= timedelta(days=window_days)


def hub_queries(intent: str) -> list[tuple[str, str, str | None]]:
    """(pipeline tag, sort, search term) listings that cover one intent."""
    terms: tuple[str | None, ...] = (None, *SEARCH_TERMS.get(intent, ()))
    return [(tag, sort, term) for term in terms for tag in PIPELINE_TAGS[intent]
            for sort in ("trendingScore", "createdAt")]


def keeps(item: dict[str, Any], intent: str, rows: dict[str, str | None], settings: Settings, now: datetime) -> bool:
    repo, tags = item.get("id", ""), item.get("tags") or []
    return (bool(repo) and is_original(repo, tags) and not ADAPTER.search(repo)
            and matches_intent(intent, repo, rows[intent], rows) and bool(item.get("createdAt"))
            and (item.get("likes") or 0) >= settings.min_likes)


def release_of(item: dict[str, Any], intent: str) -> Release:
    return Release(item["id"], intent, item["createdAt"], item.get("likes") or 0, item.get("downloads") or 0,
                   float(item.get("trendingScore") or 0), license_of(item.get("tags") or []))


def candidates(intent: str, rows: dict[str, str | None], fetch: Callable[..., list[dict]],
               settings: Settings, now: datetime) -> dict[str, Release]:
    found: dict[str, Release] = {}
    for tag, sort, term in hub_queries(intent):
        for item in fetch(tag, sort, settings.per_query, term):
            if not keeps(item, intent, rows, settings, now):
                continue
            release = found.setdefault(item["id"], release_of(item, intent))
            if tag not in release.pipeline_tags:
                release.pipeline_tags.append(tag)
    return found


def one_per_model(found: dict[str, Release]) -> dict[str, Release]:
    """Ergo, Ergo-bf16 and Ergo-mxfp8 from one org are one release: keep the most trending repo."""
    best: dict[tuple[str, str], Release] = {}
    for release in found.values():
        family = (release.repo.split("/", 1)[0].lower(), model_key(release.repo))
        if family not in best or (release.trending, release.likes) > (best[family].trending, best[family].likes):
            best[family] = release
    return {r.repo: r for r in best.values()}


def bare(repo: str) -> str:
    """model_key without punctuation: "MiniMaxH3" and "MiniMax-H3" compare equal."""
    return re.sub(r"[^a-z0-9]", "", model_key(repo))


def drop_remixes(found: dict[str, Release]) -> dict[str, Release]:
    """A repo named after another org's release ("someone/X-Minimax-H3-Hybrid", or a same-name copy
    with fewer likes) is a remix even when it carries no base_model tag."""
    originals = [(r.repo.split("/", 1)[0].lower(), bare(r.repo), r.likes) for r in found.values()]

    def remix(release: Release) -> bool:
        org, name = release.repo.split("/", 1)[0].lower(), bare(release.repo)
        return any(other_org != org and len(other) >= 5 and other in name
                   and (other != name or other_likes > release.likes)
                   for other_org, other, other_likes in originals)

    return {repo: r for repo, r in found.items() if not remix(r)}


def scan(catalog: dict[str, Any], pool_models: list[dict[str, Any]], previous: dict[str, Any],
         fetch: Callable[..., list[dict]] = hub_fetch, settings: Settings | None = None,
         now: datetime | None = None) -> dict[str, Any]:
    """One radar run. ``previous`` is the last radar.json (first_seen survives across runs)."""
    settings = settings or Settings()
    now = now or datetime.now(timezone.utc)
    stamp = now.isoformat(timespec="seconds")
    seen = {r["repo"]: r["first_seen"] for rows in previous.get("intents", {}).values() for r in rows}
    in_pool = pool_keys(pool_models)
    rows = {r["id"]: r.get("classify") for r in catalog["intents"]}
    cache: dict[tuple[str, str, str | None], list[dict]] = {}

    def cached(tag: str, sort: str, limit: int, search: str | None = None) -> list[dict]:
        if (tag, sort, search) not in cache:
            cache[(tag, sort, search)] = fetch(tag, sort, limit, search)
        return cache[(tag, sort, search)]

    report: dict[str, Any] = {"generated_at": stamp, "source": HUB_API, "settings": asdict(settings),
                              "intents": {}, "skipped": {}}
    for intent in rows:
        if intent in SKIPPED_INTENTS:
            report["skipped"][intent] = SKIPPED_INTENTS[intent]
            continue
        if intent not in PIPELINE_TAGS:
            raise KeyError(f"intent {intent!r} has no pipeline tags and is not skipped: map it in release_radar.py")
        # remixes are judged against every original (old ones too), the window comes last
        known = drop_remixes(one_per_model(candidates(intent, rows, cached, settings, now)))
        found = {repo: r for repo, r in known.items() if fresh(r.created_at, now, settings.window_days)}
        for release in found.values():
            release.in_pool = model_key(release.repo) in in_pool
            release.first_seen = seen.get(release.repo, stamp)
            release.new = release.repo not in seen
        ranked = sorted(found.values(), key=lambda r: (-r.trending, -r.likes, r.repo))
        report["intents"][intent] = [asdict(r) for r in ranked[: settings.top_per_intent]]
    return report


def render_markdown(report: dict[str, Any]) -> str:
    lines = [f"# Release radar — {report['generated_at'][:10]}", "",
             "Open-weight releases per intent from the Hugging Face Hub (trending and newest, originals only).",
             "A discovery list, not a measurement: nothing here is a bestmodel.run number.", ""]
    for intent, rows in report["intents"].items():
        new = sum(r["new"] for r in rows)
        lines += [f"## {intent} ({len(rows)} releases, {new} new)", "",
                  "| | Repo | Created | Likes | Trending | License | In pool |", "|---|---|---|---|---|---|---|"]
        for r in rows:
            flag = "🆕" if r["new"] else ""
            lines.append(f"| {flag} | [{r['repo']}](https://huggingface.co/{r['repo']}) | {r['created_at'][:10]} | "
                         f"{r['likes']} | {r['trending']:g} | {r['license'] or '—'} | {'yes' if r['in_pool'] else 'no'} |")
        lines.append("")
    for intent, reason in report["skipped"].items():
        lines.append(f"- `{intent}` skipped: {reason}")
    return "\n".join(lines) + "\n"


def new_count(report: dict[str, Any]) -> int:
    return sum(r["new"] for rows in report["intents"].values() for r in rows)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "data/release-radar")
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--pool", type=Path, default=POOL_MODELS)
    parser.add_argument("--window-days", type=int, default=Settings.window_days)
    parser.add_argument("--min-likes", type=int, default=Settings.min_likes)
    args = parser.parse_args(argv)
    radar_path = args.out / "radar.json"
    previous = json.loads(radar_path.read_text()) if radar_path.exists() else {}
    report = scan(json.loads(args.catalog.read_text()), json.loads(args.pool.read_text())["models"], previous,
                  fetch=hub_fetch, settings=Settings(window_days=args.window_days, min_likes=args.min_likes))
    args.out.mkdir(parents=True, exist_ok=True)
    radar_path.write_text(json.dumps(report, indent=1, ensure_ascii=False) + "\n")
    (args.out / "RADAR.md").write_text(render_markdown(report))
    print(f"release radar: {new_count(report)} new release(s) -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
