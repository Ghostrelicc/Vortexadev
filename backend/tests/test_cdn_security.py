"""Exercise local and remote CDN generation without loading the panel service."""
import ast
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlsplit, parse_qs

import pytest

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def profiles(tls_only, plain_port=80):
    tree = ast.parse(MAIN.read_text())
    body = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_connection_profiles_base"]
    cdn = {"name": "Tengine", "url": "cdn.example.com", "address": "origin.example.com",
           "tlsOnly": tls_only, "transports": ["ws", "xhttp"]}

    def link(proto, username, host, port, uid, **options):
        return f"{proto}://{uid}@{options['address']}:{port}?" + urlencode({
            "security": "tls" if options["tls"] else "none",
            "type": options["network"], "mode": options.get("mode", ""), "host": host,
        })

    ns = {
        "Any": Any, "LOCAL_NODE_ID": "local", "_REALITY_TRANSPORTS": (),
        "_NODE_ONLY_PROTOCOLS": ("wireguard", "amneziawg", "mtproto"),
        "_proto_host": lambda p: "local.example.com",
        "_xray_origin_host": lambda p: "local.example.com",
        "_local_node_host": lambda: "local.example.com",
        "_fleet_local_allowed": lambda a: True,
        "_fleet_nodes_for_account": lambda a, skip: [{"id": "remote", "host": "remote.example.com", "label": "Singapore"}],
        "cdns_for_account": lambda account, proto, node: [{**cdn, "address": f"{node}.origin.example.com"}],
        "_cdn_transports": lambda c: c["transports"],
        "_is_raw_ip_host": lambda h: False,
        "node_display_label": lambda h: h,
        "_profile_remark": lambda *args, **kwargs: "CDN",
        "_xray_link_dial": lambda dial, origin, net, tls: dial,
        "_xray_uri": link,
        "_xray_path": lambda p, n, m: "/gateway" if n == "xhttp" else "/ws",
        "_xhttp_profile_mode": lambda m: m,
        "assert_xhttp_consistent": lambda *args: None,
    }
    exec(compile(ast.Module(body=body, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns["_connection_profiles_base"]({
        "id": "a1", "username": "sample", "protocol": "vless", "uuid": "test-id",
        "transports": ["ws", "xhttp"], "xhttpMode": "auto", "cdnOnly": True,
        "cfTlsPort": 443, "cfNtlsPort": plain_port,
    })


@pytest.mark.parametrize("node", ["local.origin.example.com", "Singapore"])
@pytest.mark.parametrize("network", ["ws", "xhttp"])
def test_ntls_selection_never_emits_tls_or_port_443(node, network):
    rows = [p for p in profiles(False) if p["node"] == node and p["network"] == network]
    assert len(rows) == 1
    assert rows[0]["security"] == "none"
    assert rows[0]["port"] == 80
    parsed = urlsplit(rows[0]["link"])
    assert parsed.port == 80
    assert parse_qs(parsed.query)["security"] == ["none"]


def test_tls_selection_emits_only_tls_for_both_nodes():
    rows = profiles(True)
    assert len(rows) == 4
    assert {(p["security"], p["port"]) for p in rows} == {("tls", 443)}


def test_ntls_preserves_selected_plain_port_for_both_nodes():
    rows = profiles(False, 8080)
    assert len(rows) == 4
    assert {(p["security"], p["port"]) for p in rows} == {("none", 8080)}