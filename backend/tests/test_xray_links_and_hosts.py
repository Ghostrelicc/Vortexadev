"""Generated-link regressions for every Xray protocol.

Covers what a user actually copies off the subscription page:
  * VLESS / VMESS / Trojan over tcp, ws, httpupgrade, xhttp, grpc
  * TCP carries NO path (and no serviceName)
  * gRPC carries its own serviceName (never a WS path), mode=gun, alpn=h2
  * private/LAN literals are never published as a host

main.py boots the whole FastAPI app on import, so the pure helpers are
extracted from its AST and executed in an isolated namespace.
"""
from __future__ import annotations

import ast
import base64
import json
import pathlib
from urllib.parse import parse_qs, quote, urlsplit

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = (ROOT / "backend/agent/main.py").read_text(encoding="utf-8")

WANT_FUNCS = {
    "_is_private_host",
    "_public_host",
    "_xray_path",
    "_xray_uri",
    "_vmess_link_tcp",
}
WANT_NAMES = {"REAL_PATHS", "XHTTP_MODE_PATHS"}


def _namespace() -> dict:
    tree = ast.parse(SRC)
    keep: list[ast.stmt] = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in WANT_FUNCS:
            keep.append(node)
        elif isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id in WANT_NAMES for t in node.targets
        ):
            keep.append(node)
    ns: dict = {
        "base64": base64,
        "json": json,
        "quote": quote,
        "Optional": __import__("typing").Optional,
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), "<main-subset>", "exec"), ns)
    # xhttp mode paths live in their own module; the subset only needs a stub.
    ns.setdefault("XHTTP_MODE_PATHS", {})
    return ns


NS = _namespace()
PROTOS = ("vless", "vmess", "trojan")
NETS = ("tcp", "ws", "httpupgrade", "xhttp", "grpc")
GRPC_SERVICE = {"vmess": "cdn", "vless": "rpc", "trojan": "static"}


def _link(proto: str, net: str, tls: bool, port: int) -> str:
    if proto == "vmess":
        return NS["_vmess_link_tcp"]("u1", "vpn.example.com", port, "uuid-1",
                                     tls=tls, network=net)
    return NS["_xray_uri"](proto, "u1", "vpn.example.com", port, "uuid-1",
                           tls=tls, network=net)


def _query(link: str) -> dict:
    if link.startswith("vmess://"):
        return json.loads(base64.b64decode(link[len("vmess://"):]).decode())
    return {k: v[0] for k, v in parse_qs(urlsplit(link).query).items()}


@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("net", NETS)
@pytest.mark.parametrize("tls", [True, False])
def test_every_protocol_transport_combo_builds_a_link(proto, net, tls):
    link = _link(proto, net, tls, 443 if tls else 80)
    assert link and "://" in link
    decoded = base64.b64decode(link[len("vmess://"):]).decode() if link.startswith("vmess://") else link
    assert "vpn.example.com" in decoded


@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("port", [443, 80, 2053, 8080])
def test_tcp_has_no_path_on_any_port(proto, port):
    tls = port in (443, 2053)
    link = _link(proto, "tcp", tls, port)
    q = _query(link)
    assert NS["_xray_path"](proto, "tcp") == ""
    assert not q.get("path")
    assert not q.get("serviceName")
    decoded = base64.b64decode(link[len("vmess://"):]).decode() if link.startswith("vmess://") else link
    assert str(port) in decoded


@pytest.mark.parametrize("proto", PROTOS)
def test_grpc_uses_its_own_service_name(proto):
    q = _query(_link(proto, "grpc", True, 443))
    svc = q.get("serviceName") or q.get("path")  # vmess carries it in "path"
    assert svc == GRPC_SERVICE[proto]
    assert (q.get("mode") or q.get("type")) == "gun"
    assert q.get("alpn") == "h2"


@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("net", ["ws", "httpupgrade", "xhttp"])
def test_path_transports_keep_their_own_path(proto, net):
    path = NS["_xray_path"](proto, net)
    assert path.startswith("/")
    q = _query(_link(proto, net, True, 443))
    assert (q.get("path") or "") == path


@pytest.mark.parametrize(
    "value",
    ["10.0.0.5", "192.168.1.10", "172.16.4.2", "127.0.0.1", "100.64.0.1", "169.254.1.1", "::1"],
)
def test_private_literals_are_never_publishable(value):
    assert NS["_is_private_host"](value) is True
    assert NS["_public_host"](value) == ""


@pytest.mark.parametrize("value", ["vpn.example.com", "8.8.8.8", "2606:4700::1111"])
def test_public_hosts_pass_through(value):
    assert NS["_is_private_host"](value) is False
    assert NS["_public_host"](value) == value
