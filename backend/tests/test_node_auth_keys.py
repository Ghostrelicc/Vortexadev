import ast
import re
import time
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
SRC = MAIN.read_text()


def _load(names, extra=None):
    tree = ast.parse(SRC)
    body = [n for n in tree.body
            if (isinstance(n, ast.FunctionDef) and n.name in names)
            or (isinstance(n, (ast.Assign, ast.AnnAssign)) and any(
                isinstance(t, ast.Name) and t.id.startswith("_NODE_AUTH")
                for t in ([n.target] if isinstance(n, ast.AnnAssign) else n.targets)))]
    ns = {"time": time, "re": re, **(extra or {})}
    exec(compile(ast.Module(body=body, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_changed_certificate_never_overwrites_enrolled_pin():
    stored = {"node-a": "a" * 64}
    writes = []
    ns = _load({"_set_node_pin"}, {
        "_node_slug": lambda n: n,
        "_fingerprint": lambda f: f if isinstance(f, str) and len(f) == 64 else "",
        "_get_node_pin": lambda n: stored.get(n, ""),
        "_NODE_PINS": stored,
        "_node_pin_key": lambda n: n,
        "kv_set": lambda k, v: writes.append((k, v)),
    })
    assert ns["_set_node_pin"]("node-a", "b" * 64) == "a" * 64
    assert stored["node-a"] == "a" * 64
    assert writes == []
    assert ns["_set_node_pin"]("node-b", "b" * 64) == "b" * 64
    assert writes == [("node-b", "b" * 64)]


def test_install_key_is_random_per_install_not_shared():
    fn = SRC[SRC.index("embedded_secret = "):][:120]
    assert "secrets.token_urlsafe(48)" in fn
    assert 'embedded_secret = os.environ.get("NODE_SHARED_SECRET"' not in SRC


def test_learned_node_key_excludes_fleet_secret():
    import os
    os.environ["NODE_SHARED_SECRET"] = "fleet"
    ns = _load({"_node_secret_candidates", "_node_slug", "_split_secrets"}, {
        "os": os, "HTTPException": Exception,
        "_load_node_secrets": lambda: {"n1": ["per-node"]},
    })
    assert ns["_node_secret_candidates"]("n1") == ["per-node"]
    assert "fleet" in ns["_node_secret_candidates"]("n2")


def test_repeated_auth_failures_block_ip():
    ns = _load({"_node_auth_blocked", "_node_auth_failed"})
    for _ in range(19):
        ns["_node_auth_failed"]("1.2.3.4")
    assert not ns["_node_auth_blocked"]("1.2.3.4")
    ns["_node_auth_failed"]("1.2.3.4")
    assert ns["_node_auth_blocked"]("1.2.3.4")
    assert not ns["_node_auth_blocked"]("5.6.7.8")
