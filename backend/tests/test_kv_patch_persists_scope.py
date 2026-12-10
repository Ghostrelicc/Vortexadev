import ast
import json
import threading
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def merge_fn():
    funcs = [n for n in ast.parse(MAIN.read_text()).body
             if isinstance(n, ast.FunctionDef) and n.name == "_kv_merge_patch"]
    assert funcs
    store = {}
    ns = {"json": json, "_kv_merge_lock": threading.Lock(),
          "kv_get": lambda k, d: store.get(k, d),
          "kv_set": lambda k, v: store.__setitem__(k, v)}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns["_kv_merge_patch"], store


def test_patch_returns_value_and_keeps_existing_scopes():
    merge, store = merge_fn()
    store["accountScopes.v1"] = json.dumps({"old": {"nodes": ["n1"]}})
    out = merge("accountScopes.v1", {"new": {"nodes": ["n2"]}}, [])
    assert out == {"old": {"nodes": ["n1"]}, "new": {"nodes": ["n2"]}}
    assert json.loads(store["accountScopes.v1"]) == out


def test_patch_on_empty_store_is_truthy():
    merge, _ = merge_fn()
    assert merge("accountScopes.v1", {"a": {"nodes": ["n1"]}}, [])


def test_remove_drops_only_named_entries():
    merge, store = merge_fn()
    store["k"] = json.dumps({"a": 1, "b": 2})
    assert merge("k", {}, ["a"]) == {"b": 2}
