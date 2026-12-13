"""REALITY / Vision link rules for the panel backend (must match connection-profiles.ts)."""
from __future__ import annotations

import json
import os
import pathlib
import sys
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
os.environ.setdefault("AUTOSCRIPT_DB", "/tmp/grvpn-test-reality.db")

import main as m  # noqa: E402

UUID = "11111111-1111-4111-8111-111111111111"
HOP = {"publicKey": "OuIYnViuKQCHZ7w3PvE5GqjPEHj755ltmSpZ0NRH2EI", "shortId": "a1b2c3d4e5f60718",
       "serverName": "vpn.test", "fingerprint": "chrome"}


def q(link: str) -> dict:
    return {k: v[0] for k, v in parse_qs(urlsplit(link).query).items()}


def test_allow_list_reality_vless_only():
    assert {"tcp", "reality-tcp", "reality-xhttp"} <= m._valid_transports_for("vless")
    for proto in ("vmess", "trojan"):
        allowed = m._valid_transports_for(proto)
        assert "reality-tcp" not in allowed and "reality-xhttp" not in allowed
        assert "tcp" in allowed


def test_reality_tcp_link():
    link = m._reality_uri("alice", "vpn.test", UUID, "reality-tcp", HOP, flow="xtls-rprx-vision-udp443")
    p = q(link)
    assert link.startswith(f"vless://{UUID}@vpn.test:443?")
    assert p["type"] == "tcp" and p["security"] == "reality"
    assert p["pbk"] == HOP["publicKey"] and p["sid"] == HOP["shortId"] and p["sni"] == "vpn.test"
    assert p["spx"] == "/spider" and "path" not in p
    assert p["flow"] == "xtls-rprx-vision-udp443" and p["headerType"] == "none" and p["fp"] == "chrome"


def test_reality_tcp_uses_generated_spider_path():
    hop = {**HOP, "spiderX": "/0123456789abcdef"}
    assert q(m._reality_uri("alice", "vpn.test", UUID, "reality-tcp", hop))["spx"] == hop["spiderX"]


def test_reality_tcp_default_flow():
    assert q(m._reality_uri("alice", "vpn.test", UUID, "reality-tcp", HOP))["flow"] == "xtls-rprx-vision"


def test_reality_requires_full_strength_public_material():
    assert m._clean_reality({"tcp": HOP})["tcp"]["shortId"] == "a1b2c3d4e5f60718"
    assert m._clean_reality({"tcp": {**HOP, "shortId": "a1b2"}}) == {}
    assert m._clean_reality({"tcp": {**HOP, "publicKey": "a" * 44}}) == {}


def test_reality_xhttp_link_is_stream_one_without_flow():
    p = q(m._reality_uri("alice", "vpn.test", UUID, "reality-xhttp", HOP, flow="xtls-rprx-vision"))
    assert p["type"] == "xhttp" and p["security"] == "reality" and p["mode"] == "stream-one"
    assert p["path"] == "/playback" and p["host"] == "vpn.test" and "flow" not in p


def test_no_reality_without_reported_keys():
    assert not m._reality_for_node("never-reported-node")


def test_flow_only_on_vless_tcp_tls():
    tcp = m._xray_uri("vless", "alice", "vpn.test", 443, UUID, tls=True, network="tcp", flow="xtls-rprx-vision")
    assert q(tcp).get("flow") == "xtls-rprx-vision"
    assert q(tcp).get("alpn") == "http/1.1"
    for net in ("ws", "grpc", "xhttp", "httpupgrade"):
        link = m._xray_uri("vless", "alice", "vpn.test", 443, UUID, tls=True, network=net, flow="xtls-rprx-vision")
        assert "flow=" not in link, net
    # VMess TCP accepts flow= without crashing, and never emits it.
    vm = m._xray_uri("vmess", "alice", "vpn.test", 2087, UUID, tls=True, network="tcp", flow="xtls-rprx-vision")
    assert "flow" not in vm


def test_fleet_tcp_tls_and_reality_use_the_assigned_node_listener(monkeypatch):
    node = {"id": "node-a", "aliases": ["stable-uuid"], "host": "node.example.com", "label": "Node A"}
    monkeypatch.setattr(m, "_fleet_nodes_for_account", lambda *_args, **_kwargs: [node])
    monkeypatch.setattr(m, "kv_get", lambda *_: '{"stable-uuid":{"tcp":' + json.dumps(HOP) + '}}')
    account = {"protocol": "vless", "username": "alice", "uuid": UUID,
               "transports": ["tcp", "reality-tcp"], "cfTlsPort": 2087}

    tcp, reality = m._fleet_xray_profiles(account)
    assert tcp["port"] == 443 and q(tcp["link"])["security"] == "tls"
    assert reality["host"] == node["host"] and reality["sni"] == HOP["serverName"]
    assert q(reality["link"])["pbk"] == HOP["publicKey"]
    assert m._raw_tcp_tls_port("vmess", 443) == 2087
    assert m._raw_tcp_tls_port("trojan", 2053) == 2053


def test_fleet_profiles_keep_reported_alternate_ports(monkeypatch):
    node = {"id": "node-a", "aliases": [], "host": "vpn.test", "label": "Node A"}
    monkeypatch.setattr(m, "_fleet_nodes_for_account", lambda *_args, **_kwargs: [node])
    monkeypatch.setattr(m, "kv_get", lambda *_: json.dumps({
        "node-a": {"tcpTlsPorts": [2443], "vmessTcpTlsPort": 2444, "tcp": {**HOP, "port": 2443}}
    }))
    account = {"protocol": "vless", "username": "alice", "uuid": UUID,
               "transports": ["tcp", "reality-tcp"], "cfTlsPort": 443}
    profiles = m._fleet_xray_profiles(account)
    assert [(profile["network"], profile["port"]) for profile in profiles] == [
        ("tcp", 2443), ("reality-tcp", 2443),
    ]
    assert all(urlsplit(profile["link"]).port == 2443 for profile in profiles)



def test_raw_fleet_links_dial_reported_origin_and_keep_tls_names(monkeypatch):
    node = {"id": "a", "aliases": [], "host": "vpn.test", "label": "Node A"}
    monkeypatch.setattr(m, "_fleet_nodes_for_account", lambda *_args, **_kwargs: [node])
    monkeypatch.setattr(m, "kv_get", lambda *_: json.dumps({"a": {
        "directAddress": "93.184.216.34", "tcpTlsPorts": [2447], "tcp": {**HOP, "port": 443},
        "zivpn": {"port": 7300, "obfs": "node obfs"},
    }}))
    monkeypatch.setattr(m, "_fleet_local_allowed", lambda *_: False)
    xray = {"protocol": "vless", "username": "alice", "uuid": UUID, "transports": ["tcp", "reality-tcp"]}
    tcp, reality = m._fleet_xray_profiles(xray)
    assert [(urlsplit(p["link"]).hostname, p["port"]) for p in (tcp, reality)] == [
        ("93.184.216.34", 2447), ("93.184.216.34", 443),
    ]
    assert q(tcp["link"])["sni"] == "vpn.test"
    assert q(reality["link"])["sni"] == HOP["serverName"]
    assert m._fleet_xray_profiles({**xray, "cdnOnly": True}) == []

    monkeypatch.setattr(m, "_proto_host", lambda *_: "panel.test")
    [zi] = m._connection_profiles_base({"protocol": "zivpn", "username": "alice", "password": "a/b"})
    assert urlsplit(zi["link"]).hostname == "93.184.216.34"
    assert zi["port"] == 7300 and q(zi["link"])["obfs"] == "node obfs"
