"""Hashed assets are served whole or fail fast; /api/public/* reaches its owner.

* A route chunk whose tail could not be read used to send ~60 KB and then hang
  the connection, leaving the account page on its skeleton forever.
* /api/public/panel-identity (and every other TanStack-only public route) was
  stripped to /public/... and answered 406 "Only HTML requests are supported here".
"""
import ast
import asyncio
import os
import re
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAIN = ROOT / "backend" / "agent" / "main.py"
SRC = MAIN.read_text(encoding="utf-8")

STATIC_FUNCS = {
    "_static_asset_roots", "_static_asset_parts", "_read_whole_asset",
    "_load_static_asset", "_frontend_static_file",
}
ROUTE_FUNCS = {"_is_tanstack_public_route"}


def _extract(funcs):
    tree = ast.parse(SRC)
    keep = []
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in funcs:
            keep.append(n)
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            if any(getattr(t, "id", "").startswith(("_STATIC_", "_FASTAPI_PUBLIC_")) for t in targets):
                keep.append(n)
    ns = {"asyncio": asyncio, "os": os, "Request": object}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def _static_ns(tmp_path, build_files, retained_files=None):
    build = tmp_path / "build"
    build.mkdir()
    for name, data in build_files.items():
        (build / name).write_bytes(data)
    retained = tmp_path / "retained"
    if retained_files is not None:
        retained.mkdir()
        for name, data in retained_files.items():
            (retained / name).write_bytes(data)
    ns = _extract(STATIC_FUNCS)
    ns["_static_asset_roots"] = lambda: ([build], [retained] if retained.is_dir() else [])
    return ns


def test_full_chunk_is_sent_with_every_byte(tmp_path):
    body = b"x" * 107032
    ns = _static_ns(tmp_path, {"acct-B92.js": body})
    resp = asyncio.run(ns["_frontend_static_file"]("/assets/acct-B92.js"))
    assert resp.status_code == 200
    assert resp.body == body
    assert resp.headers["content-length"] == "107032"
    assert resp.headers["content-type"].startswith("text/javascript")


def test_hanging_read_fails_fast_with_503_instead_of_stalling(tmp_path):
    ns = _static_ns(tmp_path, {"acct.js": b"x" * 1000})
    ns["_STATIC_READ_TIMEOUT_S"] = 0.3
    ns["_read_whole_asset"] = lambda c: time.sleep(2) or b""
    started = time.monotonic()
    resp = asyncio.run(ns["_frontend_static_file"]("/assets/acct.js"))
    assert time.monotonic() - started < 1.5
    assert resp.status_code == 503
    assert "no-store" in resp.headers["cache-control"]


def test_unreadable_build_copy_falls_back_to_retained_chunk(tmp_path):
    good = b"y" * 5000
    ns = _static_ns(tmp_path, {"acct.js": b"y" * 5000}, {"acct.js": good})
    real = ns["_read_whole_asset"]

    def flaky(candidate):
        if candidate.parent.name == "build":
            raise OSError("[Errno 5] Input/output error")
        return real(candidate)

    ns["_read_whole_asset"] = flaky
    resp = asyncio.run(ns["_frontend_static_file"]("/assets/acct.js"))
    assert resp.status_code == 200
    assert resp.body == good


def test_missing_chunk_still_answers_404(tmp_path):
    ns = _static_ns(tmp_path, {"other.js": b"z"})
    resp = asyncio.run(ns["_frontend_static_file"]("/assets/gone-ABC.js"))
    assert resp.status_code == 404


def test_traversal_is_rejected(tmp_path):
    ns = _static_ns(tmp_path, {"a.js": b"z"})
    assert asyncio.run(ns["_frontend_static_file"]("/assets/../secret")) is None


def test_panel_identity_and_bot_routes_go_to_tanstack():
    fn = _extract(ROUTE_FUNCS)["_is_tanstack_public_route"]
    assert fn("/api/public/panel-identity") is True
    assert fn("/api/public/bot/me") is True


def test_node_pairing_routes_stay_in_fastapi():
    fn = _extract(ROUTE_FUNCS)["_is_tanstack_public_route"]
    for p in ("/api/public/node-handshake", "/api/public/node-heartbeat", "/api/public/node-rpc",
              "/api/public/node-ssh-usage", "/api/public/node-install/tok123",
              "/api/public/node-install-progress/n1", "/api/public/broadcast/x.png"):
        assert fn(p) is False, p


def test_every_fastapi_public_route_is_kept_and_every_other_public_file_is_forwarded():
    fn = _extract(ROUTE_FUNCS)["_is_tanstack_public_route"]
    fastapi_paths = set(re.findall(r'@app\.(?:get|post|put|patch|delete)\("(/public/[^"]+)"', SRC))
    for p in fastapi_paths:
        concrete = re.sub(r"\{[^}]+\}", "sample", p)
        assert fn("/api" + concrete) is False, p
    fastapi_static = {p for p in fastapi_paths if "{" not in p}
    for f in (ROOT / "src/routes/api/public").rglob("*.ts"):
        rel = f.relative_to(ROOT / "src/routes/api/public").with_suffix("").as_posix()
        rel = rel.replace("$", "sample").replace(".", "/") if rel != "node-agent.tar.gz" else rel
        if "/public/" + rel in fastapi_static:
            continue
        assert fn("/api/public/" + rel) is True, rel


def test_every_panel_kv_route_reaches_the_tanstack_store():
    # Single-key KV used to be answered from FastAPI's settings table while
    # kv-batch and the server jobs used TanStack's store, so the local node
    # read Online from one and Offline from the other.
    fn = _extract({"_is_tanstack_panel_route"})["_is_tanstack_panel_route"]
    assert fn("/api/panel/kv/nodes.v1")
    assert fn("/api/panel/kv/accountScopes.v1")
    assert fn("/api/panel/kv-batch")
    assert fn("/api/panel/state")
    assert not fn("/api/accounts")
    assert not fn("/panel/kv/nodes.v1")  # internal legacy read stays in FastAPI
