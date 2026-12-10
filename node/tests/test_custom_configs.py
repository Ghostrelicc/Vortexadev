import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.services import xray_config


def _cfg(cid, name, port, **kw):
    return {"id": cid, "name": name, "protocol": "vless", "transport": "ws", "security": "tls",
            "port": port, "path": f"/{cid}", "enabled": True, **kw}


USERS = [
    {"protocol": "vless", "uuid": "11111111-1111-1111-1111-111111111111", "username": "alice",
     "accountId": "a1", "transports": ["ws"], "configIds": ["cfgA1", "cfgB2"]},
    {"protocol": "vless", "uuid": "22222222-2222-2222-2222-222222222222", "username": "bob",
     "accountId": "b1", "transports": ["ws"], "configIds": ["cfgA1"]},
]


def _custom(cfg):
    return [i for i in cfg["inbounds"] if str(i.get("tag", "")).startswith("cfg-")]


def test_two_configs_of_same_type_get_own_tag_and_port(monkeypatch):
    monkeypatch.setattr(xray_config, "cert_paths", lambda env=None: ("/c.pem", "/k.pem"))
    policy = {"customConfigs": [_cfg("cfgA1", "WS TLS Cloudflare", 31001), _cfg("cfgB2", "WS TLS Direct", 31002)]}
    inb = {i["tag"]: i for i in _custom(xray_config.build(USERS, policy))}
    assert set(inb) == {"cfg-cfgA1", "cfg-cfgB2"}
    assert inb["cfg-cfgA1"]["port"] == 31001 and inb["cfg-cfgB2"]["port"] == 31002
    assert inb["cfg-cfgA1"]["streamSettings"]["wsSettings"]["path"] == "/cfgA1"
    assert len(inb["cfg-cfgA1"]["settings"]["clients"]) == 2
    assert len(inb["cfg-cfgB2"]["settings"]["clients"]) == 1


def test_disabled_reserved_and_conflicting_ports_skipped():
    policy = {"customConfigs": [
        _cfg("cfgA1", "a", 31001),
        _cfg("cfgB2", "b", 31001),
        _cfg("cfgC3", "c", 443, transport="grpc"),
        _cfg("cfgD4", "d", 31004, enabled=False),
    ]}
    ok, warnings = xray_config.custom_configs(policy)
    assert [c["id"] for c in ok] == ["cfgA1"]
    assert any("31001" in w for w in warnings) and any("443" in w for w in warnings)


def test_no_custom_configs_leaves_default_inbounds_untouched():
    a = xray_config.build(USERS, {})
    assert not _custom(a)


def _shared_env(monkeypatch):
    monkeypatch.setattr(xray_config, "cert_paths", lambda env=None: ("/c.pem", "/k.pem"))
    monkeypatch.setattr(xray_config, "reality_settings", lambda env=None: None)


def test_tls_configs_share_cloudflare_ports_by_path(monkeypatch):
    _shared_env(monkeypatch)
    policy = {"customConfigs": [_cfg("cfgA1", "a", 443), _cfg("cfgB2", "b", 2053)]}
    cfg = xray_config.build(USERS, policy)
    inb = {i["tag"]: i for i in cfg["inbounds"]}
    a, b = inb["cfg-cfgA1"], inb["cfg-cfgB2"]
    assert a["listen"] == "127.0.0.1" and "security" not in a["streamSettings"]
    assert inb["front-tls-443"]["settings"]["fallbacks"][0] == {"path": "/cfgA1", "dest": f'127.0.0.1:{a["port"]}', "xver": 1}
    assert inb["front-tls-2053"]["settings"]["fallbacks"][0]["dest"] == f'127.0.0.1:{b["port"]}'
    assert not xray_config.LAST_BUILD_ERRORS


def test_shared_port_same_path_rejected_but_other_path_ok():
    policy = {"customConfigs": [_cfg("cfgA1", "a", 8080, security="ntls", path="/x"),
                                _cfg("cfgB2", "b", 8080, security="ntls", path="/x"),
                                _cfg("cfgC3", "c", 8080, security="ntls", path="/y"),
                                _cfg("cfgD4", "d", 443, path="/stream")]}
    ok, errors = xray_config.custom_configs_detailed(policy)
    assert [c["id"] for c in ok] == ["cfgA1", "cfgC3"]
    assert "already routed" in errors["cfgB2"] and "built-in" in errors["cfgD4"]


def test_custom_port_99_dedicated_and_conflict():
    policy = {"customConfigs": [_cfg("cfgA1", "a", 99, security="ntls"), _cfg("cfgB2", "b", 99, security="ntls")]}
    ok, errors = xray_config.custom_configs_detailed(policy)
    assert [c["id"] for c in ok] == ["cfgA1"] and not ok[0]["shared"]
    assert "'a'" in errors["cfgB2"]


def test_reality_config_uses_node_private_key(monkeypatch):
    hop = {"privateKey": "P" * 43, "publicKey": "Q" * 43, "shortIds": ["abcd1234"], "serverNames": ["x.com"]}
    monkeypatch.setattr(xray_config, "reality_settings", lambda env=None: {"tcp": hop, "xhttp": hop})
    c = _cfg("cfgR1", "r", 31500, security="reality", transport="tcp", path="", realityDest="www.cloudflare.com:443",
             realityServerNames=["www.cloudflare.com"], realityShortIds=["0123456789abcdef"], flow="xtls-rprx-vision")
    users = [{**USERS[0], "configIds": ["cfgR1"]}]
    inb = {i["tag"]: i for i in xray_config.custom_inbounds(users, {"customConfigs": [c]})}
    rs = inb["cfg-cfgR1"]["streamSettings"]["realitySettings"]
    assert rs["privateKey"] == "P" * 43 and rs["dest"] == "www.cloudflare.com:443" and rs["shortIds"] == ["0123456789abcdef"]
    assert inb["cfg-cfgR1"]["settings"]["clients"][0]["flow"] == "xtls-rprx-vision"
