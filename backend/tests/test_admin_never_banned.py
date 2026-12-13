"""The admin's own browser must never feed fail2ban or lose the panel.

A stale gate cookie with a valid admin session used to log panel-gate-reject
on every poll; fail2ban then blocked the admin's address on 80/443 for hours.
"""
import ast
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAIN = ROOT / "backend" / "agent" / "main.py"
SRC = MAIN.read_text(encoding="utf-8")


def _ns(funcs):
    tree = ast.parse(SRC)
    funcs = funcs | {"_device_address"}
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in funcs]
    ns = {"time": time, "_PANEL_TRUSTED_ENV": [], "kv_get": lambda k, d="": "",
          "_parse_trusted_nets": lambda s: [], "ADMIN_IP_TTL": 24 * 3600.0,
          "_ADMIN_IPS": {}}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_recent_admin_address_is_trusted_and_never_feeds_fail2ban():
    ns = _ns({"_panel_ip_trusted"})
    ns["_ADMIN_IPS"]["198.51.100.9"] = time.time()
    assert ns["_panel_ip_trusted"]("198.51.100.9") is True
    assert ns["_panel_ip_trusted"]("::ffff:198.51.100.9") is True
    assert ns["_panel_ip_trusted"]("203.0.113.50") is False


def test_admin_address_older_than_a_day_is_not_trusted():
    ns = _ns({"_panel_ip_trusted"})
    ns["_ADMIN_IPS"]["198.51.100.9"] = time.time() - 25 * 3600
    assert ns["_panel_ip_trusted"]("198.51.100.9") is False


def test_new_admin_address_is_lifted_from_fail2ban():
    calls = []
    ns = _ns({"_note_admin_ip"})
    ns["_fail2ban_trust_async"] = calls.append
    ns["_note_admin_ip"]("198.51.100.9")
    ns["_note_admin_ip"]("198.51.100.9")
    ns["_note_admin_ip"]("127.0.0.1")
    assert calls == ["198.51.100.9"]


def test_valid_session_with_stale_gate_cookie_is_let_through():
    src = SRC[SRC.index("async def _panel_gate"):]
    src = src[:src.index("\n@app") if "\n@app" in src else len(src)]
    assert "_admin_session_valid(request)" in src
    assert src.index("if regate:") < src.index('print(f"panel-gate-reject')
