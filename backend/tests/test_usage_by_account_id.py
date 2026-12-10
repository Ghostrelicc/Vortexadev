"""Node agents key usage and devices by account ID, not by username.

The panel resolved remote usage by username only and read the fleet device
view by username only, so every API answered 0 B used, 0 devices, offline.
"""
import ast
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
FUNCS = {"_account_identity", "_fleet_online_count"}


def _ns():
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in FUNCS]
    con = sqlite3.connect(":memory:", check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("CREATE TABLE accounts (id TEXT, username TEXT, protocol TEXT, account_uuid TEXT, uuid TEXT, created_at TEXT)")
    con.executemany("INSERT INTO accounts VALUES (?,?,?,?,?,?)", [
        ("vless-1", "hiba", "vless", "uuid-v", "u1", "1"),
        ("ssh-1", "ali", "ssh", "uuid-s", "u2", "2"),
    ])

    @contextmanager
    def db():
        yield con

    ns = {
        "db": db, "time": time, "_IDENT_CACHE": {}, "_IDENT_TTL": 30,
        "_PLANE_OF_PROTO": {"vless": "xray", "vmess": "xray", "trojan": "xray", "ssh": "ssh"},
        "SSH_LOGIN_PREFIX": "vortexa-",
        "_col": lambda r, k, d=None: r[k] if k in r.keys() else d,
        "ssh_login_names": lambda u, a=None: [f"vortexa-{u}"],
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_usage_keyed_by_account_id_is_charged():
    ns = _ns()
    assert ns["_account_identity"]("vless-1", "xray") == ("vless-1", "uuid-v")
    assert ns["_account_identity"]("ssh-1", "ssh") == ("ssh-1", "uuid-s")


def test_usage_keyed_by_username_still_works():
    ns = _ns()
    assert ns["_account_identity"]("hiba", "xray") == ("vless-1", "uuid-v")


def test_ssh_linux_login_resolves_to_account():
    ns = _ns()
    assert ns["_account_identity"]("vortexa-ali", "ssh") == ("ssh-1", "uuid-s")


def test_unknown_name_is_not_charged():
    ns = _ns()
    assert ns["_account_identity"]("ghost", "xray") == ("", "")


def test_online_devices_found_under_account_id():
    ns = _ns()
    view = {"vless-1": {"ips": ["1.2.3.4", "5.6.7.8"]}}
    assert ns["_fleet_online_count"](view, "vless-1", "hiba") == 2


def test_online_devices_merged_across_keys_without_double_count():
    ns = _ns()
    view = {"ssh-1": {"ips": ["1.1.1.1"]}, "vortexa-ali": {"ips": ["1.1.1.1", "2.2.2.2"]}}
    assert ns["_fleet_online_count"](view, "ssh-1", "ali") == 2


def test_offline_account_reads_zero():
    ns = _ns()
    assert ns["_fleet_online_count"]({}, "vless-1", "hiba") == 0
