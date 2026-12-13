import ast
import base64
import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlsplit

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
NAMES = {"_clean_fleet_configs", "_custom_config_profiles", "_custom_config_link", "_tcp_spider_path"}


def load(store):
    tree = ast.parse(MAIN.read_text(encoding="utf-8"))
    body = [
        node for node in tree.body
        if (isinstance(node, ast.FunctionDef) and node.name in NAMES)
        or (isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "REALITY_TCP_SPIDER_PATH" for target in node.targets
        ))
    ]
    ns = {
        "json": json, "re": re, "base64": base64, "quote": quote, "Any": Any,
        "kv_get": lambda k, d="": store.get(k, d),
        "node_display_label": lambda h: h,
        "FLEET_CONFIGS_KEY": "fleet.nodeConfigs",
        "FLEET_ACCOUNT_CONFIGS_KEY": "fleet.accountConfigs",
        "_CFG_HOST_RE": re.compile(r"^[a-z0-9.-]{1,253}$"),
    }
    exec(compile(ast.Module(body=body, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


CFGS = [
    {"id": "cfgA1", "nodeId": "n1", "name": "VLESS WS TLS Cloudflare", "protocol": "vless", "transport": "ws",
     "security": "tls", "address": "104.16.1.1", "host": "cf.example.com", "sni": "", "port": 31001,
     "path": "/cf", "allowInsecure": False},
    {"id": "cfgB2", "nodeId": "n1", "name": "VLESS WS TLS Direct", "protocol": "vless", "transport": "ws",
     "security": "tls", "address": "", "host": "", "sni": "custom.example.com", "port": 31002,
     "path": "/direct", "allowInsecure": True},
    {"id": "cfgC3", "nodeId": "n1", "name": "Off", "protocol": "vless", "transport": "ws",
     "security": "tls", "port": 31003, "path": "/x"},
]
NODES = [{"id": "n1", "host": "vpn.example.com", "label": "DE", "aliases": []}]
ACCT = {"id": "acc1", "uuid": "11111111-1111-1111-1111-111111111111", "protocol": "vless", "username": "alice"}


def _store(selected, configs=CFGS):
    ns = load({})
    return {
        "fleet.nodeConfigs": json.dumps(ns["_clean_fleet_configs"](configs)),
        "fleet.accountConfigs": json.dumps({"acc1": selected}),
    }


def test_two_selected_configs_each_get_own_link_with_own_values():
    ns = load(_store(["cfgA1", "cfgB2"]))
    rows = ns["_custom_config_profiles"](ACCT, NODES)
    assert [r["configId"] for r in rows] == ["cfgA1", "cfgB2"]
    a, b = rows
    qa = parse_qs(urlsplit(a["link"]).query)
    assert urlsplit(a["link"]).hostname == "104.16.1.1" and urlsplit(a["link"]).port == 31001
    assert qa["host"] == ["cf.example.com"] and qa["sni"] == ["cf.example.com"] and qa["path"] == ["/cf"]
    assert "allowInsecure" not in qa
    qb = parse_qs(urlsplit(b["link"]).query)
    assert urlsplit(b["link"]).hostname == "vpn.example.com"
    assert qb["sni"] == ["custom.example.com"] and qb["allowInsecure"] == ["1"]
    assert unquote(urlsplit(a["link"]).fragment).endswith("VLESS WS TLS Cloudflare")


def test_sni_falls_back_to_host_then_root_domain():
    ns = load(_store(["cfgC3"]))
    row = ns["_custom_config_profiles"](ACCT, NODES)[0]
    assert parse_qs(urlsplit(row["link"]).query)["sni"] == ["vpn.example.com"]


def test_deleted_or_unassigned_configs_are_excluded():
    ns = load(_store(["cfgA1", "gone99"], configs=[CFGS[0]]))
    assert [r["configId"] for r in ns["_custom_config_profiles"](ACCT, NODES)] == ["cfgA1"]
    assert ns["_custom_config_profiles"](ACCT, []) == []


def test_account_without_selection_gets_no_custom_links():
    ns = load(_store([]))
    assert ns["_custom_config_profiles"](ACCT, NODES) == []


def test_reality_config_link_uses_node_public_key_and_config_short_id():
    rc = {"id": "cfgR1", "nodeId": "n1", "name": "Reality CF", "protocol": "vless", "transport": "tcp",
          "security": "reality", "address": "1.2.3.4", "port": 31500, "path": "", "flow": "xtls-rprx-vision",
          "fingerprint": "firefox", "realityServerNames": ["www.cloudflare.com"], "realityShortIds": ["0123456789abcdef"]}
    store = _store(["cfgR1"], CFGS + [rc])
    ns = load(store)
    ns["_reality_for_node"] = lambda nid: {"tcp": {"publicKey": "PUBKEY123", "shortId": "aa11bb22"}}
    rows = ns["_custom_config_profiles"](ACCT, NODES)
    assert len(rows) == 1
    q = parse_qs(urlsplit(rows[0]["link"]).query)
    assert q["security"] == ["reality"] and q["pbk"] == ["PUBKEY123"] and q["sid"] == ["0123456789abcdef"]
    assert q["spx"] == ["/spider"] and "path" not in q
    assert q["sni"] == ["www.cloudflare.com"] and q["fp"] == ["firefox"] and q["flow"] == ["xtls-rprx-vision"]
    assert urlsplit(rows[0]["link"]).port == 31500
    assert unquote(urlsplit(rows[0]["link"]).fragment) == "DE · Reality CF"

    rc["realitySpiderX"] = "/0123456789abcdef"
    generated_store = _store(["cfgR1"], CFGS + [rc])
    generated = load(generated_store)
    generated["_reality_for_node"] = ns["_reality_for_node"]
    links = generated["_custom_config_profiles"](ACCT, NODES)
    assert parse_qs(urlsplit(links[0]["link"]).query)["spx"] == [rc["realitySpiderX"]]
