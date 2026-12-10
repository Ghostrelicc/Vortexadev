"""Telegram MTProto proxy accounts: secrets, links per server, settings."""
import importlib
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

AGENT = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT))
mtp = importlib.import_module("mtproto_conf")

SECRET = "0123456789abcdef0123456789abcdef"


def test_fake_tls_link_carries_secret_and_domain():
    links = mtp.links(SECRET, host="203.0.113.5", port=9443, tls_domain="www.google.com")
    assert [l["mode"] for l in links] == ["tls"]
    q = parse_qs(urlparse(links[0]["https"]).query)
    assert q["server"] == ["203.0.113.5"] and q["port"] == ["9443"]
    assert q["secret"] == ["ee" + SECRET + "www.google.com".encode().hex()]
    assert links[0]["tg"].startswith("tg://proxy?")


def test_secure_links_use_dd_prefix():
    links = mtp.links(SECRET, host="h", port=1, tls_domain="a.b", tls=False, secure=True)
    assert links[0]["secret"] == "dd" + SECRET


def test_pasted_prefixed_secret_is_accepted():
    assert mtp.clean_secret("dd" + SECRET.upper()) == SECRET
    with pytest.raises(ValueError):
        mtp.clean_secret("not-hex")


def test_settings_refuse_used_ports_and_bad_ad_tags():
    with pytest.raises(ValueError, match="already used"):
        mtp.clean_panel_settings({"port": 443})
    with pytest.raises(ValueError, match="Ad tag"):
        mtp.clean_panel_settings({"adTag": "xyz"})
    with pytest.raises(ValueError, match="at least one"):
        mtp.clean_panel_settings({"tls": False, "secure": False})
    # Stored junk is repaired instead of breaking every heartbeat.
    assert mtp.clean_panel_settings({"port": 443, "adTag": "x"}, strict=False)["port"] == 9443


def test_per_server_port_and_ad_tag_override_the_panel_values():
    panel = mtp.clean_panel_settings({
        "port": 2443, "adTag": "a" * 32,
        "nodes": {"node-2": {"port": 3443, "adTag": "b" * 32}},
    })
    assert mtp.node_settings(panel, ["node-1"])["port"] == 2443
    two = mtp.node_settings(panel, ["node-2"])
    assert two["port"] == 3443 and two["adTag"] == "b" * 32


def test_node_report_never_needs_a_secret():
    clean = mtp.clean_server_info({"installed": True, "port": 9443, "running": True,
                                   "tlsDomain": "www.google.com", "secret": SECRET})
    assert "secret" not in repr(clean)
    assert mtp.clean_server_info({"installed": False, "port": 9443}) == {}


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


def test_create_proxy_account_gets_a_secret_and_one_link_per_server(panel):
    main, c = panel
    r = c.post("/accounts", json={"protocol": "mtproto", "username": "tg-ali",
                                  "durationDays": 30, "quotaGb": 5, "ipLimit": 2})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["protocol"] == "mtproto" and a["quotaGb"] == 5 and a["ipLimit"] == 2
    assert mtp.valid_secret(a["password"])

    # No server reported the proxy yet: no links.
    assert c.get(f"/accounts/{a['id']}/mtproto").json()["servers"] == []

    main._store_node_mtproto(main.LOCAL_NODE_ID, {"installed": True, "port": 9443, "running": True,
                                                  "tlsDomain": "www.google.com"}, "127.0.0.1")
    main._WG_LOCAL_IP[:] = [9e18, "203.0.113.10"]
    bundle = c.get(f"/accounts/{a['id']}/mtproto").json()
    assert len(bundle["servers"]) == 1
    link = bundle["servers"][0]["links"][0]["https"]
    q = parse_qs(urlparse(link).query)
    assert q["server"] == ["203.0.113.10"] and q["port"] == ["9443"]
    assert q["secret"][0].startswith("ee" + a["password"])


def test_new_secret_replaces_the_old_one(panel):
    _, c = panel
    a = c.post("/accounts", json={"protocol": "mtproto", "username": "tg-rot", "durationDays": 30}).json()
    out = c.post(f"/accounts/{a['id']}/mtproto/rotate").json()
    assert mtp.valid_secret(out["secret"]) and out["secret"] != a["password"]
    assert c.get(f"/accounts/{a['id']}").json()["password"] == out["secret"]


def test_bad_secret_is_refused(panel):
    _, c = panel
    r = c.post("/accounts", json={"protocol": "mtproto", "username": "tg-bad",
                                  "password": "hello", "durationDays": 30})
    assert r.status_code == 400


def test_settings_reach_the_heartbeat_reply_shape(panel):
    main, c = panel
    r = c.put("/routing/mtproto", json={"port": 2443, "tlsDomain": "www.cloudflare.com",
                                        "adTag": "c" * 32, "nodes": {"node-9": {"port": 3443}}})
    assert r.status_code == 200, r.text
    assert r.json()["port"] == 2443
    assert c.put("/routing/mtproto", json={"port": 80}).status_code == 400
    want = main._mtpconf.node_settings(main.mtproto_settings_load(), main._mtproto_node_keys("node-9"))
    assert want == {"port": 3443, "tlsDomain": "www.cloudflare.com", "adTag": "c" * 32,
                    "tls": True, "secure": False, "connsPerDevice": 8}


def test_user_set_keeps_mtproto_and_old_sets_keep_their_revision(panel):
    main, _ = panel
    old = {"xray": [{"username": "a"}], "ssh": [], "zivpn": []}
    rev_old = main._set_node_user_set("n1", old)
    assert main._set_node_user_set("n1", dict(old, mtproto=[])) == rev_old
    main._set_node_user_set("n1", dict(old, mtproto=[{"username": "t", "accountId": "mtproto-1",
                                                      "secret": SECRET}]))
    assert main._get_node_user_set("n1")["users"]["mtproto"][0]["username"] == "t"
