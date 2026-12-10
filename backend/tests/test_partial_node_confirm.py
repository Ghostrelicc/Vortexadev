"""A node that could not create one account still confirms all the others."""
import ast
import json
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent/main.py"


def _ns(values):
    tree = ast.parse(MAIN.read_text())
    nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef)
             and n.name == "_confirm_node_user_set"]
    ns = {"json": json, "kv_get": lambda k, d="": values.get(k, d),
          "kv_set": lambda k, v: values.__setitem__(k, v), "_node_slug": lambda n: n}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


STORED = {"rev": "r1", "users": {"ssh": [
    {"username": "alice", "accountId": "a1"}, {"username": "bob", "accountId": "b1"}]}}


def test_failed_account_excluded_others_confirmed():
    values = {}
    _ns(values)["_confirm_node_user_set"]("n1", STORED, "r1", 1, {"ssh": ["bob"]})
    row = json.loads(values["node.applied.n1"])
    assert row["users"]["ssh"] == ["alice"]
    assert row["accountIds"] == ["a1"]
    assert row["last"]["ok"] is False


def test_retry_success_confirms_everyone():
    values = {}
    ns = _ns(values)
    ns["_confirm_node_user_set"]("n1", STORED, "r1", 1, {"ssh": ["bob"]})
    ns["_confirm_node_user_set"]("n1", STORED, "r1", 2, {})
    row = json.loads(values["node.applied.n1"])
    assert sorted(row["users"]["ssh"]) == ["alice", "bob"]
    assert row["last"] is None
