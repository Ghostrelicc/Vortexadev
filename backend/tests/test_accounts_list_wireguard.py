"""The account list the node push reads carries WireGuard keys.

The push builder skips a WireGuard account without a public key and slot, so
the list must expose them (and give keyless rows a pair) like the single
account view does.
"""
import ast
import importlib
import json
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path

AGENT = Path(__file__).resolve().parents[1] / "agent"
MAIN = AGENT / "main.py"
sys.path.insert(0, str(AGENT))
wgconf = importlib.import_module("wireguard_conf")

COLS = ["id", "protocol", "username", "password", "uuid", "account_uuid", "created_at", "expires_at",
        "ip_limit", "speed_up_kbps", "speed_dn_kbps", "quota_gb", "used_bytes", "local_used_bytes",
        "status", "telegram_id", "plan_id", "note", "block_torrent", "unlock_all", "outbound_id",
        "reset_interval_days", "reset_enabled", "last_reset_at", "daily_quota_gb", "daily_quota_enabled",
        "xray_transports", "cdn_ids", "cdn_only", "sub_token", "show_raw", "cf_tls_port", "cf_ntls_port",
        "flow", "xhttp_mode", "wg_private_key", "wg_public_key", "wg_index", "wg_settings"]


def _load():
    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    con.execute(f"CREATE TABLE accounts({','.join(COLS)})")

    @contextmanager
    def db():
        yield con
        con.commit()

    tree = ast.parse(MAIN.read_text())
    keep = []
    for n in tree.body:
        if isinstance(n, ast.FunctionDef) and n.name in ("accounts_list", "_wg_assign_keys", "_col"):
            n.decorator_list = []
            keep.append(n)
    import logging
    ns = {"json": json, "sqlite3": sqlite3, "db": db, "_wgconf": wgconf, "_logger": logging.getLogger("t"),
          "Optional": __import__("typing").Optional, "Depends": lambda *a, **k: None,
          "require_auth": None, "_load_node_usage_state": lambda: None,
          "_fleet_ips_view": lambda: {}, "_fleet_online_count": lambda *a: 0}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return con, ns


def _insert(con, **vals):
    row = {c: None for c in COLS}
    row.update(vals)
    con.execute(f"INSERT INTO accounts({','.join(COLS)}) VALUES({','.join('?' * len(COLS))})",
                [row[c] for c in COLS])


def test_keyless_wireguard_account_gets_a_key_in_the_list():
    con, ns = _load()
    _insert(con, id="a1", protocol="wireguard", username="ibrahim-wg", created_at="2026-11-20")
    [a] = ns["accounts_list"](None, None)
    assert wgconf.valid_key(a["wgPublicKey"])
    assert a["wgIndex"] == 1
    assert a["wgKind"] == "wg"
    priv = con.execute("SELECT wg_private_key FROM accounts WHERE id='a1'").fetchone()[0]
    assert wgconf.public_key_of(priv) == a["wgPublicKey"]


def test_existing_wireguard_key_is_kept():
    con, ns = _load()
    priv, pub = wgconf.generate_keypair()
    _insert(con, id="a2", protocol="amneziawg", username="awg1", created_at="2026-11-20",
            wg_private_key=priv, wg_public_key=pub, wg_index=7)
    [a] = ns["accounts_list"](None, None)
    assert a["wgPublicKey"] == pub and a["wgIndex"] == 7 and a["wgKind"] == "awg"


def test_non_wireguard_accounts_have_no_wireguard_fields():
    con, ns = _load()
    _insert(con, id="a3", protocol="vless", username="v1", created_at="2026-11-20")
    [a] = ns["accounts_list"](None, None)
    assert "wgPublicKey" not in a
