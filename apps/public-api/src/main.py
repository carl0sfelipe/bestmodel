"""FastAPI application entry point.

Wires routes and dependency providers. Providers are stored on ``app.state``
and resolved lazily by FastAPI dependencies so the application starts even when
external services (Postgres, Redis, artifact storage) are unavailable.
"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from src.dependencies.artifact_vault_provider import LocalArtifactVault
from src.dependencies.auth_provider import WebAuthnConfig
from src.dependencies.database_session_provider import DatabaseSessionProvider
from src.dependencies.edge_guard import EdgeGuard
from src.dependencies.redis_queue_provider import RedisStreamQueue
from src.routes import (
    auth_route,
    badge_route,
    card_route,
    benchmark_submission_route,
    catalog_route,
    claim_route,
    contributor_route,
    hardware_match_route,
    health_route,
    leaderboard_route,
    model_match_route,
    model_pick_route,
    oauth_route,
    reported_submission_route,
    report_route,
    reproduction_route,
    rig_route,
    social_route,
    post_route,
    transparency_route,
    user_route,
)

DEFAULT_DATABASE_URL = "postgresql://bestmodel:bestmodel@localhost:5434/bestmodel"
DEFAULT_REDIS_URL = "redis://localhost:6380/0"
DEFAULT_ARTIFACT_VAULT_DIR = "./artifacts"


DEFAULT_CORS_ORIGINS = "http://localhost:3000,http://127.0.0.1:3000"


def database_url() -> str:
    """The development default must never be what production falls back to."""
    url = os.environ.get("DATABASE_URL")
    if not url and os.environ.get("BESTMODEL_ENV") == "production":
        raise RuntimeError("DATABASE_URL is required when BESTMODEL_ENV=production")
    return url or DEFAULT_DATABASE_URL


def create_app() -> FastAPI:
    app = FastAPI(title="bestmodel Public API", version="0.1.0")
    # Added before CORS so CORS wraps it: a 429 still carries the CORS headers
    # the browser needs to read it, and preflights are not counted.
    app.add_middleware(EdgeGuard)
    origins = [
        origin.strip()
        for origin in os.environ.get("CORS_ORIGINS", DEFAULT_CORS_ORIGINS).split(",")
        if origin.strip()
    ]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.database_provider = DatabaseSessionProvider(database_url())
    app.state.artifact_vault = LocalArtifactVault(
        Path(os.environ.get("ARTIFACT_VAULT_DIR", DEFAULT_ARTIFACT_VAULT_DIR))
    )
    app.state.benchmark_queue = RedisStreamQueue(
        os.environ.get("REDIS_URL", DEFAULT_REDIS_URL)
    )
    app.state.auth_config = WebAuthnConfig.from_env()
    app.include_router(health_route.router)
    app.include_router(hardware_match_route.router)
    app.include_router(model_match_route.router)
    app.include_router(model_pick_route.router)
    app.include_router(leaderboard_route.router)
    app.include_router(benchmark_submission_route.router)
    app.include_router(contributor_route.router)
    app.include_router(reported_submission_route.router)
    app.include_router(reproduction_route.router)
    app.include_router(transparency_route.router)
    app.include_router(auth_route.router)
    app.include_router(oauth_route.router)
    app.include_router(rig_route.router)
    app.include_router(catalog_route.router)
    app.include_router(claim_route.router)
    app.include_router(badge_route.router)
    app.include_router(report_route.router)
    app.include_router(card_route.router)
    app.include_router(social_route.router)  # before user_route: fixed segments first
    app.include_router(post_route.router)  # L08: posts, comments, likes
    app.include_router(user_route.router)
    return app


app = create_app()
