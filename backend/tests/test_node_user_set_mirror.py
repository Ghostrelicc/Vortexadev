"""The heartbeat-delivered user set matches what the web panel pushed.

The web panel pushes over RPC with its own revision and mirrors the same set
here. The stored copy must keep that revision, the WireGuard plane and the node
policy, so the next heartbeat confirms the push instead of replacing it.
"""
import ast
import hashlib
import json
import re
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent/main.py"


def _ns(values):
    tree = ast.parse(MAIN.read_text())
    keep = []
    for n in tree.body:
        if isinstance(n, ast.FunctionDef) and n.name in ("_set_node_user_set", "_node_users_key",
                                                          "_get_node_user_set"):
            keep.append(n)
        elif isinstance(n, ast.Assign) and any(getattr(t, "id", "") == "_USERS_REV_RE" for t in n.targets):
            keep.append(n)
    ns = {"json": json, "re": re, "hashlib": hashlib,
          "kv_get": lambda k, d="": values.get(k, d),
          "kv_set": lambda k, v: values.__setitem__(k, v), "_node_slug": lambda n: n}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


WG = [{"username": "w1", "accountId": "a1", "publicKey": "k", "wgIndex": 2, "kind": "wg"}]


def test_panel_revision_is_kept():
    values = {}
    ns = _ns(values)
    rev = ns["_set_node_user_set"]("sg-sin-01", {"xray": [], "wireguard": WG}, "1731850000000-7")
    assert rev == "1731850000000-7"
    stored = ns["_get_node_user_set"]("sg-sin-01")
    assert stored["rev"] == "1731850000000-7"


def test_wireguard_peers_and_policy_are_stored():
    values = {}
    ns = _ns(values)
    ns["_set_node_user_set"]("n1", {"wireguard": WG, "policy": {"ports": [443]}}, "r-1")
    users = ns["_get_node_user_set"]("n1")["users"]
    assert users["wireguard"] == WG
    assert users["policy"] == {"ports": [443]}


def test_invalid_revision_falls_back_to_hash():
    values = {}
    ns = _ns(values)
    rev = ns["_set_node_user_set"]("n1", {"ssh": []}, "bad rev with spaces")
    assert re.fullmatch(r"[0-9a-f]{16}", rev)
