"""Client address, per-IP limits, body limits, headers and production config."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from src.dependencies.database_session_provider import get_database_session
from src.dependencies.edge_guard import HEADERS, MAX_BODY_BYTES, client_ip
from src.main import create_app

PROXY = ("172.18.0.5", 40000)
ORIGIN = "https://www.bestmodel.run"


@pytest.fixture()
def make_client(database, monkeypatch):
    monkeypatch.setenv("CLIENT_IP_HEADER", "CF-Connecting-IP")
    monkeypatch.setenv("CORS_ORIGINS", ORIGIN)

    def build(peer=PROXY):
        app = create_app()
        app.dependency_overrides[get_database_session] = lambda: database
        return TestClient(app, client=peer)

    return build


def _from(address: str) -> dict[str, str]:
    return {"CF-Connecting-IP": address}


class _Request:
    def __init__(self, peer: str, headers: list[tuple[bytes, bytes]]) -> None:
        self.scope = {"client": (peer, 1), "headers": headers}
        self.client = type("Peer", (), {"host": peer})()


@pytest.mark.parametrize(
    ("peer", "header", "expected"),
    [
        ("172.18.0.5", b"203.0.113.7", "203.0.113.7"),  # behind the proxy
        ("8.8.8.8", b"203.0.113.7", "8.8.8.8"),         # direct client: the header is a claim
        ("172.18.0.5", b"not-an-ip", "172.18.0.5"),
        ("172.18.0.5", None, "172.18.0.5"),
    ],
)
def test_the_header_counts_only_behind_a_private_peer(monkeypatch, peer, header, expected):
    monkeypatch.setenv("CLIENT_IP_HEADER", "CF-Connecting-IP")
    headers = [(b"cf-connecting-ip", header)] if header else []
    assert client_ip(_Request(peer, headers)) == expected


def test_one_visitor_at_the_limit_does_not_block_another(make_client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "3")
    client = make_client()
    first = [client.get("/v1/model-releases", headers=_from("203.0.113.7")).status_code for _ in range(4)]
    assert first == [200, 200, 200, 429]
    assert client.get("/v1/model-releases", headers=_from("203.0.113.8")).status_code == 200


def test_a_429_is_readable_by_the_site(make_client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "1")
    client = make_client()
    headers = {**_from("203.0.113.7"), "Origin": ORIGIN}
    client.get("/v1/model-releases", headers=headers)
    blocked = client.get("/v1/model-releases", headers=headers)
    assert blocked.status_code == 429
    assert blocked.headers["access-control-allow-origin"] == ORIGIN
    assert 1 <= int(blocked.headers["retry-after"]) <= 61


def test_signups_are_limited_per_address(make_client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_SIGNUP_PER_HOUR", "2")
    client = make_client()

    def register(n: int, address: str) -> int:
        body = {"email": f"person{n}@example.org"}
        return client.post("/v1/contributors", json=body, headers=_from(address)).status_code

    assert [register(n, "203.0.113.7") for n in range(3)] == [201, 201, 429]
    assert register(9, "203.0.113.8") == 201
    # passkey signup shares the same allowance
    options = client.post("/v1/auth/passkey/register/options", json={"handle": "ada"}, headers=_from("203.0.113.7"))
    assert options.status_code == 429


def test_an_ipv6_customer_cannot_rotate_inside_a_64(make_client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "1")
    client = make_client()
    assert client.get("/v1/model-releases", headers=_from("2001:db8:1:2::1")).status_code == 200
    assert client.get("/v1/model-releases", headers=_from("2001:db8:1:2::ffff")).status_code == 429
    assert client.get("/v1/model-releases", headers=_from("2001:db8:1:3::1")).status_code == 200


def test_without_a_real_address_nobody_shares_a_bucket(make_client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "1")
    client = make_client()
    assert [client.get("/v1/model-releases").status_code for _ in range(3)] == [200, 200, 200]


def test_a_large_body_is_refused_declared_or_streamed(make_client):
    client = make_client()
    url, headers = "/v1/contributors", {"Content-Type": "application/json"}
    assert client.post(url, content=b"x" * (MAX_BODY_BYTES + 1), headers=headers).status_code == 413

    def chunks():
        for _ in range(17):
            yield b"x" * 65536

    assert client.post(url, content=chunks(), headers=headers).status_code == 413
    # artifact uploads keep their own ceiling: refused for content, not for size
    assert client.post("/v1/submissions", content=b"x" * (MAX_BODY_BYTES + 1)).status_code != 413


def test_every_response_carries_the_security_headers(make_client):
    client = make_client()
    for path in ("/v1/health", "/v1/model-releases", "/nope"):
        response = client.get(path)
        for name, value in HEADERS:
            assert response.headers[name.decode()] == value.decode(), path


def test_production_refuses_to_start_on_the_development_database(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    create_app()
    monkeypatch.setenv("BESTMODEL_ENV", "production")
    with pytest.raises(RuntimeError, match="DATABASE_URL"):
        create_app()
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@db/x")
    create_app()
