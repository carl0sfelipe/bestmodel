"""The real API, with the two OAuth providers replaced by e2e/fake-provider.mjs.

The provider addresses are swapped here, in the test launcher, so the product
has no setting that could point a real login at another server.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

if urlsplit(os.environ.get("DATABASE_URL", "")).hostname not in {"localhost", "127.0.0.1"}:
    sys.exit("DATABASE_URL must be set and point at a local throwaway database")
if os.environ.get("BESTMODEL_ENV") == "production":
    sys.exit("these tests create accounts: never run them with BESTMODEL_ENV=production")

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/public-api"))
os.environ.update(
    {
        "AUTH_RP_ID": "localhost",
        "AUTH_EXPECTED_ORIGIN": "http://localhost:3000",
        "CORS_ORIGINS": "http://localhost:3000",
        "PUBLIC_API_BASE": "http://localhost:8000",
        "ARTIFACT_VAULT_DIR": str(ROOT / ".tmp/artifacts"),
        "GITHUB_CLIENT_ID": "e2e-github",
        "GITHUB_CLIENT_SECRET": "e2e-github-secret",
        "HUGGINGFACE_CLIENT_ID": "e2e-huggingface",
        "HUGGINGFACE_CLIENT_SECRET": "e2e-huggingface-secret",
    }
)

import uvicorn  # noqa: E402

from src.main import create_app  # noqa: E402
from src.services.oauth_login import PROVIDERS  # noqa: E402

for name, config in PROVIDERS.items():
    base = f"http://127.0.0.1:4010/{name}"
    config.update(authorize_url=f"{base}/authorize", token_url=f"{base}/token", userinfo_url=f"{base}/user")

# No access log: callback URLs carry codes.
uvicorn.run(create_app(), host="127.0.0.1", port=8000, access_log=False, log_level="warning")
