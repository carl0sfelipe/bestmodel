"""Reputation-scaled posting limits (S20 anti-abuse).

L02: claim/vote rate limits scale with reputation — new accounts get low
ceilings, proven accounts get headroom. Pure module; the API layer enforces
by counting rows inside the sliding window.

The one exception is the capture bot: its claims were approved one by one in
the review queue, so the accounts in CAPTURE_BOT_HANDLES (comma list, empty by
default) get CAPTURE_BOT_DAILY_LIMIT instead of their tier's ceiling.
"""

from __future__ import annotations

import os

DEFAULT_CAPTURE_BOT_DAILY_LIMIT = 50

CLAIMS_PER_24H: dict[str, int] = {"L0": 2, "L1": 5, "L2": 10, "L3": 25, "L4": 50}
VOTES_PER_HOUR: dict[str, int] = {"L0": 5, "L1": 15, "L2": 40, "L3": 100, "L4": 250}
POSTS_PER_24H: dict[str, int] = {"L0": 3, "L1": 8, "L2": 20, "L3": 40, "L4": 80}
COMMENTS_PER_HOUR: dict[str, int] = {"L0": 5, "L1": 15, "L2": 30, "L3": 60, "L4": 120}


def claim_limit(tier: str | None) -> int:
    return CLAIMS_PER_24H.get(tier or "L0", CLAIMS_PER_24H["L0"])


def claim_limit_for(handle: str | None, tier: str | None) -> int:
    """The account's claim ceiling: its own for a capture bot, the tier's otherwise."""
    bots = {name.strip() for name in os.environ.get("CAPTURE_BOT_HANDLES", "").split(",") if name.strip()}
    if handle in bots:
        return int(os.environ.get("CAPTURE_BOT_DAILY_LIMIT") or DEFAULT_CAPTURE_BOT_DAILY_LIMIT)
    return claim_limit(tier)


def vote_limit(tier: str | None) -> int:
    return VOTES_PER_HOUR.get(tier or "L0", VOTES_PER_HOUR["L0"])


def post_limit(tier: str | None) -> int:
    return POSTS_PER_24H.get(tier or "L0", POSTS_PER_24H["L0"])


def comment_limit(tier: str | None) -> int:
    return COMMENTS_PER_HOUR.get(tier or "L0", COMMENTS_PER_HOUR["L0"])
