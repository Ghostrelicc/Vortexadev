"""Exercise the installed panel's real RPC handler without a remote VPS."""
import ast
import asyncio
import json
import re
import sys
import time
from pathlib import Path
from types import SimpleNamespace

MAIN = Path(__file__).resolve().parents[1] / "agent/main.py"


def handler_namespace():
    tree = ast.parse(MAIN.read_text())
    functions = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                 and n.name in ("_node_rpc_hosts", "public_node_rpc")]
    for function in functions:
        function.decorator_list = []
    ns = {
        "Request": object, "Depends": lambda _: None, "require_auth": None,
        "json": json, "re": re, "time": time, "asyncio": asyncio,
        "_node_slug": lambda value: value, "_NODE_BEATS": {},
        "_get_node_pin": lambda _: "trusted-pin",
        "_num": lambda value, default=0: float(value or default),
        "_agent_sibling": lambda _: SimpleNamespace(configure_client_identity=lambda *_: None),
        "_node_secret_candidates": lambda _: [],
        "_cert_fingerprint_candidates": lambda _: ["trusted-pin"],
    }
    exec(compile(ast.Module(body=functions, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_direct_ipv4_precedes_cdn_and_deduplicates():
    ns = handler_namespace()
    assert ns["_node_rpc_hosts"]("sg-sin01.edge-grvpn.com", "13.212.195.91", "13.212.195.91") == [
        "13.212.195.91", "sg-sin01.edge-grvpn.com"]


def run_rpc(monkeypatch, method, mismatch=False):
    import http.client
    attempts = []
    sent = []
    ns = handler_namespace()
    if mismatch:
        ns["_cert_fingerprint_candidates"] = lambda _: ["untrusted-pin"]

    class Connection:
        def __init__(self, host, port, **kwargs):
            attempts.append((host, port))
            self.sock = SimpleNamespace(getpeercert=lambda **_: b"cert")

        def connect(self):
            if attempts[-1][0] != "13.212.195.91":
                raise ConnectionRefusedError("CDN cannot reach agent")

        def request(self, verb, path, **kwargs):
            sent.append((verb, path))

        def getresponse(self):
            return SimpleNamespace(status=200, read=lambda: b'{"ok":true,"logs":{"xray":"running"}}',
                                   getheaders=lambda: [])

        def close(self):
            pass

    monkeypatch.setattr(http.client, "HTTPSConnection", Connection)
    async def body():
        return json.dumps({"nodeId": "sg-sin-01", "host": "sg-sin01.edge-grvpn.com",
                           "fallbackHost": "13.212.195.91", "port": 8443, "method": method,
                           "payload": {"xray": [{"accountId": "a1"}]}}).encode()
    result = asyncio.run(ns["public_node_rpc"](SimpleNamespace(body=body)))
    return result, attempts, sent


def test_logs_reach_direct_pinned_agent(monkeypatch):
    result, attempts, sent = run_rpc(monkeypatch, "logs")
    assert result["node"]["logs"]["xray"] == "running"
    assert attempts == [("13.212.195.91", 8443)]
    assert sent == [("POST", "/rpc/logs")]


def test_accounts_reach_direct_pinned_agent(monkeypatch):
    result, attempts, sent = run_rpc(monkeypatch, "users.apply")
    assert result["ok"] is True
    assert attempts == [("13.212.195.91", 8443)]
    assert sent == [("POST", "/rpc/users.apply")]


def test_mismatched_pin_sends_no_accounts_and_never_falls_back(monkeypatch):
    result, attempts, sent = run_rpc(monkeypatch, "users.apply", mismatch=True)
    assert result["ok"] is False
    assert "fingerprint mismatch" in result["error"]
    assert attempts == [("13.212.195.91", 8443)]
    assert sent == []