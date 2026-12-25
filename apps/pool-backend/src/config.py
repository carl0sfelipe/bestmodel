import os

API_PORT = 8790
DB_PATH = "data/lmpool.sqlite3"


def resolve_db_path() -> str:
    """SQLite path. BESTMODEL_POOL_DB overrides DB_PATH for tests."""
    return os.environ.get("BESTMODEL_POOL_DB", DB_PATH)


API_BASE = "https://www.localmaxxing.com/api"
THROTTLE_MS = 350
USER_AGENT = "bestmodel-backend-sync/0.1"
MIN_RUNS_MEASURED = 3
SUSPICIOUS_FRACTION = 0.92
IMPOSSIBLE_FRACTION = 1.05
ATTRIBUTION = "community pool data via localmaxxing.com public API"
USABLE_DISCRETE = 0.90
USABLE_UNIFIED = 0.75
GB_PER_B_PER_BIT = 0.15
CTX_ALLOWANCE_GB = 2.0
FIT_TIGHT = 0.12
FIT_OK = 0.35
BITS_DOMAIN = (1, 2, 3, 4, 5, 6, 7, 8, 16)
# One stream of a model with >= 1B params: nothing real comes near this. It
# also covers runs exempt from the roofline (the pool holds 85M tok/s entries).
ABSOLUTE_MAX_TOK_S = 20_000
ABSOLUTE_MIN_PARAMS_B = 1.0
# Below this a "peak VRAM" is a counter that never saw the model (issue #27).
MIN_PEAK_VRAM_GB = 0.05
# A dense model whose "peak" is under this share of its own weights was not in
# the card (InternVL3 38B at 0.1 GB). The speed stays; the memory is unknown.
# A MoE may keep its experts in RAM on purpose, so it is not judged by this.
MIN_PEAK_SHARE_OF_WEIGHTS = 0.25
