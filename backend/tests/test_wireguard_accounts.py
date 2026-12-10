"""WireGuard / AmneziaWG accounts: keys, slots, client configs, Amnezia links."""
import base64
import importlib
import os
import sys
import tempfile
from pathlib import Path

import pytest

AGENT = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT))
wgconf = importlib.import_module("wireguard_conf")

SERVER_WG = {"publicKey": "A" * 43 + "=", "port": 51820, "mtu": 1420}
SERVER_AWG = {"publicKey": "Q" * 42 + "A=", "port": 51821, "mtu": 1420,
              "jc": 5, "jmin": 40, "jmax": 70, "s1": 20, "s2": 30,
              "h1": 11, "h2": 22, "h3": 33, "h4": 44}


def test_generated_keys_are_a_real_x25519_pair():
    priv, pub = wgconf.generate_keypair()
    assert wgconf.valid_key(priv) and wgconf.valid_key(pub)
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
    from cryptography.hazmat.primitives import serialization
    k = X25519PrivateKey.from_private_bytes(base64.b64decode(priv))
    raw = k.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    assert base64.b64encode(raw).decode() == pub


def test_public_key_is_derived_from_the_private_key():
    priv, pub = wgconf.generate_keypair()
    assert wgconf.public_key_of(priv) == pub
    other_priv, other_pub = wgconf.generate_keypair()
    assert wgconf.public_key_of(other_priv) != pub
    assert wgconf.public_key_of("not a key") == ""


def test_slots_reuse_the_smallest_free_number():
    assert wgconf.next_index(set()) == 1
    assert wgconf.next_index({1, 2, 4}) == 3


def test_tunnel_addresses_per_flavour():
    assert wgconf.client_ip("wg", 1) == "10.66.0.2"
    assert wgconf.client_ip("awg", 1) == "10.67.0.2"
    assert wgconf.client_ip("wg", 300) == "10.66.1.45"


def test_node_report_keeps_public_facts_only():
    clean = wgconf.clean_server_info({
        "wg": dict(SERVER_WG, privateKey="secret"),
        "awg": dict(SERVER_AWG, h4="not-a-number"),  # broken AWG row is dropped
    })
    assert set(clean) == {"wg"}
    assert "secret" not in repr(clean)


def test_plain_wireguard_conf():
    conf = wgconf.client_conf("wg", private_key="P" * 43 + "=", index=1, server=SERVER_WG, host="203.0.113.5")
    assert "Address = 10.66.0.2/32" in conf
    assert "Endpoint = 203.0.113.5:51820" in conf
    assert "PublicKey = " + SERVER_WG["publicKey"] in conf
    assert "Jc =" not in conf


def test_amneziawg_conf_carries_obfuscation_values():
    conf = wgconf.client_conf("awg", private_key="P" * 43 + "=", index=2, server=SERVER_AWG, host="203.0.113.5")
    assert "Address = 10.67.0.3/32" in conf
    for line in ("Jc = 5", "Jmin = 40", "Jmax = 70", "S1 = 20", "S2 = 30", "H1 = 11", "H4 = 44"):
        assert line in conf


def test_ipv6_endpoint_is_bracketed():
    conf = wgconf.client_conf("wg", private_key="P" * 43 + "=", index=1, server=SERVER_WG, host="2001:db8::1")
    assert "Endpoint = [2001:db8::1]:51820" in conf


def test_amnezia_link_round_trips():
    link = wgconf.amnezia_link("awg", private_key="P" * 43 + "=", public_key="K" * 43 + "=",
                               index=1, server=SERVER_AWG, host="203.0.113.5", name="Node - ali")
    assert link.startswith("vpn://")
    doc = wgconf.decode_amnezia_link(link)
    assert doc["defaultContainer"] == "amnezia-awg"
    assert doc["hostName"] == "203.0.113.5"
    block = doc["containers"][0]["awg"]
    assert block["port"] == "51821" and block["Jc"] == "5" and block["H4"] == "44"
    import json
    last = json.loads(block["last_config"])
    assert last["client_ip"] == "10.67.0.2"
    assert "Jc = 5" in last["config"]


@pytest.fixture()
def panel(monkeypatch):
    pytest.importorskip("fastapi")
    d = tempfile.mkdtemp()
    for k, v in {"DB_PATH": f"{d}/db.sqlite", "UPLOAD_DIR": f"{d}/up", "INSTALL_ROOT": d,
                 "JWT_SECRET": "x" * 40, "NODE_SHARED_SECRET": "y" * 40}.items():
        monkeypatch.setenv(k, v)
    sys.modules.pop("main", None)
    main = importlib.import_module("main")
    main.init_db()
    from fastapi.testclient import TestClient
    main.app.dependency_overrides[main.require_auth] = lambda: "admin"
    yield main, TestClient(main.app)
    main.app.dependency_overrides.clear()
    sys.modules.pop("main", None)


def test_create_wireguard_account_gets_keys_slot_and_configs(panel):
    main, c = panel
    r = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-ali",
                                  "durationDays": 30, "speedDnKbps": 2000, "quotaGb": 10})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["protocol"] == "wireguard"
    assert wgconf.valid_key(a["wgPublicKey"])
    assert a["wgIndex"] == 1
    assert a["speedDnKbps"] == 2000 and a["quotaGb"] == 10
    # The account list never carries the client private key.
    assert all("wgPrivateKey" not in x for x in c.get("/accounts").json())

    second = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-two", "durationDays": 30}).json()
    assert second["wgIndex"] == 2

    main._store_node_wireguard(main.LOCAL_NODE_ID, {"wg": SERVER_WG, "awg": SERVER_AWG}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    bundle = c.get(f"/accounts/{a['id']}/wireguard").json()
    # A WireGuard account only ever gets the plain WireGuard config.
    assert [cfg["kind"] for cfg in bundle["configs"]] == ["wg"]
    wgcfg = bundle["configs"][0]
    assert wgcfg["endpoint"] == "203.0.113.10:51820"
    assert "Address = 10.66.0.2/32" in wgcfg["conf"]
    assert wgcfg["vpnLink"].startswith("vpn://")


def test_amneziawg_is_its_own_account_type(panel):
    main, c = panel
    main._store_node_wireguard(main.LOCAL_NODE_ID, {"wg": SERVER_WG, "awg": SERVER_AWG}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    wg_acc = c.post("/accounts", json={"protocol": "wireguard", "username": "same", "durationDays": 30}).json()
    r = c.post("/accounts", json={"protocol": "amneziawg", "username": "awg-ali", "durationDays": 30})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["protocol"] == "amneziawg" and a["wgKind"] == "awg"
    # Slots are shared, so the two flavours never hand out the same number.
    assert a["wgIndex"] != wg_acc["wgIndex"]
    bundle = c.get(f"/accounts/{a['id']}/wireguard").json()
    assert bundle["kind"] == "awg"
    assert [cfg["kind"] for cfg in bundle["configs"]] == ["awg"]
    assert bundle["configs"][0]["endpoint"] == "203.0.113.10:51821"


def test_per_account_mtu_dns_and_junk_values_reach_the_config(panel):
    main, c = panel
    main._store_node_wireguard(main.LOCAL_NODE_ID, {"awg": SERVER_AWG}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    a = c.post("/accounts", json={
        "protocol": "amneziawg", "username": "awg-mtu", "durationDays": 30,
        "wgSettings": {"clientMtu": 1280, "dns1": "9.9.9.9", "keepalive": 15,
                       "allowedIps": "10.0.0.0/8", "jc": 7, "jmin": 50, "jmax": 90},
    }).json()
    assert a["wgSettings"]["clientMtu"] == 1280
    conf = c.get(f"/accounts/{a['id']}/wireguard").json()["configs"][0]["conf"]
    for line in ("MTU = 1280", "DNS = 9.9.9.9", "PersistentKeepalive = 15",
                 "AllowedIPs = 10.0.0.0/8", "Jc = 7", "Jmin = 50", "Jmax = 90",
                 "S1 = 20", "H4 = 44"):  # S/H always follow the server
        assert line in conf, line
    # Blank values fall back to the panel default again.
    r = c.patch(f"/accounts/{a['id']}", json={"wgSettings": {}})
    assert r.status_code == 200, r.text
    conf = c.get(f"/accounts/{a['id']}/wireguard").json()["configs"][0]["conf"]
    assert "MTU = 1420" in conf and "Jc = 5" in conf


def test_bad_account_options_are_refused(panel):
    _, c = panel
    r = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-bad", "durationDays": 30,
                                  "wgSettings": {"clientMtu": 9000}})
    assert r.status_code == 400
    r = c.post("/accounts", json={"protocol": "amneziawg", "username": "awg-bad", "durationDays": 30,
                                  "wgSettings": {"jmin": 80, "jmax": 40}})
    assert r.status_code == 400


def test_settings_change_ports_for_configs_and_nodes(panel):
    main, c = panel
    assert c.get("/routing/wireguard").json()["wgPort"] == 51820
    assert c.put("/routing/wireguard", json={"wgPort": 51820, "awgPort": 51820}).status_code == 400
    assert c.put("/routing/wireguard", json={"wgPort": 53, "awgPort": 51821}).status_code == 400
    r = c.put("/routing/wireguard", json={"wgPort": 40000, "awgPort": 40001, "serverMtu": 1380,
                                         "clientMtu": 1360, "dns1": "8.8.8.8", "dns2": "8.8.4.4"})
    assert r.status_code == 200, r.text
    node = wgconf.node_settings(main.wireguard_settings_load())
    assert node["wg"] == {"port": 40000, "mtu": 1380}
    assert node["awg"]["port"] == 40001 and "s1" not in node["awg"]
    main._store_node_wireguard(main.LOCAL_NODE_ID, {"wg": SERVER_WG}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    a = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-def", "durationDays": 30}).json()
    conf = c.get(f"/accounts/{a['id']}/wireguard").json()["configs"][0]["conf"]
    assert "MTU = 1360" in conf and "DNS = 8.8.8.8, 8.8.4.4" in conf


def test_obfuscation_values_are_all_or_nothing():
    with pytest.raises(ValueError):
        wgconf.clean_panel_settings({"awgS1": 20})
    with pytest.raises(ValueError):
        wgconf.clean_panel_settings({"awgS1": 20, "awgS2": 76, "awgH1": 5, "awgH2": 6, "awgH3": 7, "awgH4": 8})
    ok = wgconf.clean_panel_settings({"awgS1": 20, "awgS2": 30, "awgH1": 5, "awgH2": 6, "awgH3": 7, "awgH4": 8})
    assert wgconf.node_settings(ok)["awg"]["h4"] == 8


def test_server_without_wireguard_offers_no_configs(panel):
    main, c = panel
    a = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-none", "durationDays": 30}).json()
    main._store_node_wireguard(main.LOCAL_NODE_ID, {}, "")
    assert c.get(f"/accounts/{a['id']}/wireguard").json()["configs"] == []


def test_user_set_keeps_wireguard_and_old_sets_keep_their_revision(panel):
    main, _ = panel
    old = {"xray": [{"username": "a"}], "ssh": [], "zivpn": []}
    rev_old = main._set_node_user_set("n1", old)
    rev_same = main._set_node_user_set("n1", dict(old, wireguard=[]))
    assert rev_old == rev_same
    main._set_node_user_set("n1", dict(old, wireguard=[{"username": "w", "publicKey": "k", "wgIndex": 1}]))
    assert main._get_node_user_set("n1")["users"]["wireguard"][0]["username"] == "w"


def test_existing_database_is_upgraded_without_losing_accounts(monkeypatch):
    pytest.importorskip("fastapi")
    import sqlite3
    d = tempfile.mkdtemp()
    db_path = f"{d}/db.sqlite"
    con = sqlite3.connect(db_path)
    con.execute("""CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        protocol TEXT NOT NULL CHECK(protocol IN ('ssh','vmess','vless','trojan','zivpn')),
        username TEXT NOT NULL, password TEXT, uuid TEXT, account_uuid TEXT,
        created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
        ip_limit INTEGER NOT NULL DEFAULT 2, speed_up_kbps INTEGER NOT NULL DEFAULT 0,
        speed_dn_kbps INTEGER NOT NULL DEFAULT 0, quota_gb INTEGER NOT NULL DEFAULT 0,
        used_bytes INTEGER NOT NULL DEFAULT 0, local_used_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active', telegram_id TEXT, plan_id TEXT, note TEXT)""")
    con.execute("INSERT INTO accounts(id,protocol,username,created_at,expires_at,used_bytes) "
                "VALUES ('vless-old','vless','old-user','2026-01-01','2027-01-01',12345)")
    con.commit()
    con.close()
    for k, v in {"DB_PATH": db_path, "UPLOAD_DIR": f"{d}/up", "INSTALL_ROOT": d,
                 "JWT_SECRET": "x" * 40, "NODE_SHARED_SECRET": "y" * 40}.items():
        monkeypatch.setenv(k, v)
    sys.modules.pop("main", None)
    main = importlib.import_module("main")
    try:
        main.init_db()
        from fastapi.testclient import TestClient
        main.app.dependency_overrides[main.require_auth] = lambda: "admin"
        c = TestClient(main.app)
        r = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-new", "durationDays": 30})
        assert r.status_code == 200, r.text
        r = c.post("/accounts", json={"protocol": "amneziawg", "username": "awg-new", "durationDays": 30})
        assert r.status_code == 200, r.text
        rows = {a["username"]: a for a in c.get("/accounts").json()}
        assert rows["old-user"]["usedBytes"] == 12345
        assert rows["wg-new"]["protocol"] == "wireguard"
    finally:
        main.app.dependency_overrides.clear()
        sys.modules.pop("main", None)


def test_amnezia_link_has_no_empty_preshared_key():
    """The AmneziaVPN iOS app writes `PresharedKey = <psk_key>` whenever the
    key exists; an empty value breaks the tunnel (endless reconnecting)."""
    import json
    link = wgconf.amnezia_link("awg", private_key="P" * 43 + "=", public_key="K" * 43 + "=",
                               index=1, server=SERVER_AWG, host="203.0.113.5", name="n")
    block = wgconf.decode_amnezia_link(link)["containers"][0]["awg"]
    last = json.loads(block["last_config"])
    assert "psk_key" not in last
    assert last["server_pub_key"] == SERVER_AWG["publicKey"]
    assert last["H1"] == "11" and last["S2"] == "30"


def test_subscription_page_for_amneziawg_shows_only_its_configs(panel):
    main, c = panel
    a = c.post("/accounts", json={"protocol": "amneziawg", "username": "awg-sub",
                                  "durationDays": 30}).json()
    main._store_node_wireguard(main.LOCAL_NODE_ID, {"wg": SERVER_WG, "awg": SERVER_AWG}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    with main.db() as db:
        tok = db.execute("SELECT sub_token FROM accounts WHERE id = ?", (a["id"],)).fetchone()[0]
    data = main._sub_page_data(tok)
    # No Xray / CDN / Cloudflare-port profiles for a direct UDP protocol.
    assert data["profiles"] == []
    assert data["mtproto"] == []
    assert [w["kind"] for w in data["wireguard"]] == ["awg"]
    w = data["wireguard"][0]
    assert w["endpoint"] == "203.0.113.10:51821"
    assert "Jc = 5" in w["conf"] and w["vpnLink"].startswith("vpn://")
    assert main.connection_profiles(main.row_to_account(
        main.db().__enter__().execute("SELECT * FROM accounts WHERE id = ?", (a["id"],)).fetchone())) == []


def test_endpoint_uses_the_servers_own_address_not_the_cdn(panel):
    """Heartbeats reach the panel through its (Cloudflare) domain; the config
    must still dial the server itself, or WireGuard never handshakes."""
    main, _ = panel
    # Node reports its own address, heartbeat arrived from a Cloudflare edge.
    main._store_node_wireguard("node-a", {"wg": dict(SERVER_WG, ip="45.77.10.7")}, "172.67.10.10")
    assert main._wireguard_for_node("node-a")["ip"] == "45.77.10.7"


def test_cloudflare_source_address_is_never_an_endpoint(panel):
    main, _ = panel
    # Older node (no own address) behind a Cloudflare-proxied panel domain.
    main._store_node_wireguard("node-b", {"wg": SERVER_WG}, "104.21.33.44")
    assert "ip" not in main._wireguard_for_node("node-b")
    main._store_node_wireguard("node-c", {"wg": SERVER_WG}, "2606:4700:3030::1")
    assert "ip" not in main._wireguard_for_node("node-c")


def test_direct_source_address_still_used_for_older_nodes(panel):
    main, _ = panel
    main._store_node_wireguard("node-d", {"wg": SERVER_WG}, "45.77.10.9")
    assert main._wireguard_for_node("node-d")["ip"] == "45.77.10.9"


def test_telegram_proxy_uses_the_servers_own_address(panel):
    main, _ = panel
    main._store_node_mtproto("node-e", {"installed": True, "port": 8443, "ip": "45.77.10.8"}, "172.67.10.10")
    assert main._mtproto_for_node("node-e")["ip"] == "45.77.10.8"
    main._store_node_mtproto("node-f", {"installed": True, "port": 8443}, "172.67.10.10")
    assert "ip" not in main._mtproto_for_node("node-f")


def test_mismatched_stored_public_key_is_repaired_from_the_private_key(panel):
    # The node installs the peer by its public key; the client signs with the
    # private key. A row whose two keys do not belong together never shakes hands.
    main, c = panel
    a = c.post("/accounts", json={"protocol": "wireguard", "username": "wg-fix",
                                  "durationDays": 30}).json()
    with main.db() as db:
        priv = db.execute("SELECT wg_private_key FROM accounts WHERE id = ?", (a["id"],)).fetchone()[0]
        db.execute("UPDATE accounts SET wg_public_key = ? WHERE id = ?", ("B" * 43 + "=", a["id"]))
    row = main._wg_assign_keys(a["id"])
    assert main._col(row, "wg_public_key", "") == wgconf.public_key_of(priv)
    assert main._col(row, "wg_private_key", "") == priv
    assert main._col(row, "wg_index", 0) == a["wgIndex"]
