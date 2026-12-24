"""Client address, per-IP limits, body limits and security headers.

Production reaches the API through a Cloudflare tunnel that skips Caddy, so
whatever has to hold in every deployment lives here and not in the Caddyfile.

The socket peer is the proxy, never the visitor. ``CLIENT_IP_HEADER`` names the
header the proxy sets, and it is only read when the peer is on a private
network: a client that reaches the port directly cannot pick its own address.
Counters live in the process, which matches the single uvicorn worker we run.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import time
from typing import Any, Callable

logger = logging.getLogger(__name__)

HEADERS = (
    (b"strict-transport-security", b"max-age=31536000"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
)
MAX_BODY_BYTES = 1024 * 1024
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
UPLOAD_PATHS = {"/v1/submissions"}
MAX_TRACKED_KEYS = 50_000

SIGNUP_PATHS = {"/v1/contributors", "/v1/auth/passkey/register/options"}
COMPUTE_PREFIXES = ("/v1/match/", "/v1/pick")
# Images embedded in READMEs arrive through shared proxies: one address there
# is thousands of readers.
UNLIMITED_PREFIXES = ("/v1/badges/", "/v1/cards/", "/v1/health")


def _parse(value: str | None) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address((value or "").strip())
    except ValueError:
        return None


def resolve_client(scope: dict[str, Any]) -> str | None:
    """The visitor's address, or None when only the proxy's is known."""
    peer = _parse((scope.get("client") or ("",))[0])
    if peer is None:
        return None
    if not (peer.is_private or peer.is_loopback):
        return str(peer)
    name = os.environ.get("CLIENT_IP_HEADER", "").strip().lower().encode()
    values = [value for key, value in scope.get("headers", []) if name and key == name]
    forwarded = _parse(values[0].decode("latin-1")) if len(values) == 1 else None
    return str(forwarded) if forwarded else None


def client_ip(request: Any) -> str:
    """Address for quotas and audit logs; falls back to the socket peer."""
    peer = request.client.host if request.client else "unknown"
    return resolve_client(request.scope) or peer


def _limit(name: str, default: int) -> int:
    return int(os.environ.get(name) or default)


def _rules(method: str, path: str) -> list[tuple[str, int, int]]:
    """(bucket, limit, window in seconds) that apply to a request."""
    if path.startswith(UNLIMITED_PREFIXES):
        return []
    rules = [("all", _limit("RATE_LIMIT_PER_MINUTE", 240), 60)]
    if path.startswith(COMPUTE_PREFIXES):
        rules.append(("compute", _limit("RATE_LIMIT_COMPUTE_PER_MINUTE", 60), 60))
    if method == "POST" and path in SIGNUP_PATHS:
        rules.append(("signup", _limit("RATE_LIMIT_SIGNUP_PER_HOUR", 10), 3600))
    return rules


def _network(address: str) -> str:
    """One IPv6 customer holds a whole /64, so the limit counts the /64."""
    parsed = ipaddress.ip_address(address)
    if parsed.version == 6:
        return str(ipaddress.ip_network(f"{parsed}/64", strict=False))
    return address


class BodyTooLarge(Exception):
    pass


class EdgeGuard:
    """Pure ASGI middleware, so streamed bodies are counted and never buffered."""

    def __init__(self, app: Callable, clock: Callable[[], float] = time.monotonic) -> None:
        self.app = app
        self.clock = clock
        self.windows: dict[tuple[str, str], tuple[float, int]] = {}
        self.warned = False

    async def __call__(self, scope: dict[str, Any], receive: Callable, send: Callable) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False
        received = 0

        async def guarded_send(message: dict[str, Any]) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                present = {key.lower() for key, _ in message.get("headers", [])}
                extra = [pair for pair in HEADERS if pair[0] not in present]
                message = {**message, "headers": [*message.get("headers", []), *extra]}
            await send(message)

        path = scope["path"].rstrip("/") or "/"
        retry_after = self._over_limit(scope, path)
        if retry_after is not None:
            detail = "too many requests from this address; try again later"
            await _reply(guarded_send, 429, detail, [(b"retry-after", str(retry_after).encode())])
            return

        limit = MAX_UPLOAD_BYTES if path in UPLOAD_PATHS else MAX_BODY_BYTES
        too_large = f"body larger than {limit // (1024 * 1024)} MB"
        declared = dict(scope.get("headers", [])).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await _reply(guarded_send, 413, too_large)
            return

        async def counted_receive() -> dict[str, Any]:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise BodyTooLarge
            return message

        async def app_send(message: dict[str, Any]) -> None:
            # FastAPI turns an error while reading the body into its own 400;
            # that answer is dropped so the client learns the real reason.
            if received <= limit or started:
                await guarded_send(message)

        try:
            await self.app(scope, counted_receive, app_send)
        except BodyTooLarge:
            if started:
                raise
        if received > limit and not started:
            await _reply(guarded_send, 413, too_large)

    def _over_limit(self, scope: dict[str, Any], path: str) -> int | None:
        """Seconds to wait when a limit is exceeded, None when the request may go on."""
        rules = _rules(scope["method"], path)
        if not rules:
            return None
        address = resolve_client(scope)
        if address is None:
            # Counting the proxy would put every visitor in one bucket and take
            # the site down, so without a real address there is no limit.
            if not self.warned and _parse((scope.get("client") or ("",))[0]) is not None:
                self.warned = True
                logger.warning("no client address behind the proxy; per-IP limits are off (CLIENT_IP_HEADER)")
            return None
        now, network = self.clock(), _network(address)
        if len(self.windows) > MAX_TRACKED_KEYS:
            self.windows = {key: window for key, window in self.windows.items() if window[0] > now}
        for bucket, limit, seconds in rules:
            ends, count = self.windows.get((bucket, network), (0.0, 0))
            if ends <= now:
                ends, count = now + seconds, 0
            self.windows[(bucket, network)] = (ends, count + 1)
            if count >= limit:
                return max(1, int(ends - now) + 1)
        return None


async def _reply(
    send: Callable, status: int, detail: str, headers: list[tuple[bytes, bytes]] | None = None
) -> None:
    body = json.dumps({"detail": detail}).encode()
    base = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    await send({"type": "http.response.start", "status": status, "headers": [*base, *(headers or [])]})
    await send({"type": "http.response.body", "body": body})
