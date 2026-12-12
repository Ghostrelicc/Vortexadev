import ast
import asyncio
import json
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def load():
    values = {}
    tree = ast.parse(MAIN.read_text())
    body = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_confirm_node_user_set"]
    ns = {"json": json, "kv_get": lambda k, default="": values.get(k, default),
          "kv_set": lambda k, v: values.__setitem__(k, v), "_node_slug": lambda n: n}
    exec(compile(ast.Module(body=body, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns["_confirm_node_user_set"], values


SET = {"rev": "new-set", "users": {
    "ssh": [{"username": "vortexa-ibrahim", "accountId": "ssh-1"}],
    "xray": [{"username": "ibrahim-xhttp", "accountId": "x-1"},
             {"username": "ibrahim-wifi", "accountId": "x-2"}], "zivpn": []}}


def test_exact_revision_confirms_all_three_accounts():
    confirm, values = load()
    confirm("sg-sin-02", SET, "new-set", 1000)
    report = json.loads(values["node.applied.sg-sin-02"])
    assert report["pushed"] == 3
    assert report["users"]["ssh"] == ["vortexa-ibrahim"]
    assert report["accountIds"] == ["ssh-1", "x-1", "x-2"]
    assert report["confirmedAt"] == 1000


def test_empty_or_old_revision_does_not_confirm_delivery():
    confirm, values = load()
    for revision in ("", "old-set"):
        confirm("sg-sin-02", SET, revision, 1000)
        assert values == {}


def test_later_pending_set_keeps_last_actual_confirmation():
    confirm, values = load()
    confirm("sg-sin-02", SET, "new-set", 1000)
    confirm("sg-sin-02", {**SET, "rev": "next-set"}, "new-set", 2000)
    report = json.loads(values["node.applied.sg-sin-02"])
    assert report["confirmedAt"] == 1000
    assert report["rev"] == "new-set"


def local_apply(fail=False):
    tree = ast.parse(MAIN.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "node_local_apply")
    node.decorator_list = []
    confirmations = []
    class Database:
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def execute(self, *args): return self
        def fetchall(self): return []
    class Request:
        async def json(self): return SET["users"]
    class HttpError(Exception): pass
    def provision(account):
        if fail: raise RuntimeError("provision failed")
    ns = {"Request": Request, "Depends": lambda x: None, "require_auth": None,
          "HTTPException": HttpError, "db": Database, "provision_account": provision, "_local_agent_active": lambda: False,
          "LOCAL_NODE_ID": "local-01", "time": type("Clock", (), {"time": staticmethod(lambda: 1)}),
          "_set_node_user_set": lambda node, body: "local-rev",
          "_get_node_user_set": lambda node: {"rev": "local-rev", "users": SET["users"]},
          "_confirm_node_user_set": lambda *args: confirmations.append(args)}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(MAIN), "exec"), ns)
    # Local apply requires an explicit protocol just like the real node payload.
    payload = {plane: [{**u, "protocol": "ssh" if plane == "ssh" else "vless"} for u in rows]
               for plane, rows in SET["users"].items()}
    request = Request()
    async def body(): return payload
    request.json = body
    result = asyncio.run(ns["node_local_apply"](request))
    return result, confirmations


def test_local_node_confirms_three_successfully_applied_accounts():
    result, confirmations = local_apply()
    assert result["applied"] == 3
    assert result["ok"] is True
    assert confirmations[0][0] == "local-01"
    assert confirmations[0][2:] == ("local-rev", 1000, {})


def test_local_provision_failure_confirms_none_of_the_failed_accounts():
    # Every account failed, so every one is listed as failed: the recorded
    # confirmation therefore contains none of them.
    result, confirmations = local_apply(fail=True)
    assert result["ok"] is False
    assert result["applied"] == 0
    failed = confirmations[0][4]
    assert failed == {"ssh": ["vortexa-ibrahim"], "xray": ["ibrahim-xhttp", "ibrahim-wifi"]}