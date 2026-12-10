import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent import sessions
from agent.services import limits, xray_config

USERS = [{"protocol": "vless", "uuid": "11111111-1111-1111-1111-111111111111", "username": "alice",
          "accountId": "a1", "transports": ["ws", "grpc", "xhttp", "tcp"]}]


def _vhost(tmp_path, monkeypatch, proxy: bool):
    pp = " proxy_protocol" if proxy else ""
    path = tmp_path / "grvpn-node.conf"
    path.write_text(f"listen 127.0.0.1:8081{pp};\nlisten 127.0.0.1:8082{pp} http2;\n")
    monkeypatch.setattr(xray_config, "NGINX_VHOST", path)


def _build(monkeypatch, reality=None):
    monkeypatch.setattr(xray_config, "cert_paths", lambda env=None: ("/c.pem", "/k.pem"))
    monkeypatch.setattr(xray_config, "reality_settings", lambda env=None: reality)
    return {i["tag"]: i for i in xray_config.build(USERS, {})["inbounds"]}


def _nginx_fallbacks(inb):
    out = []
    for i in inb.values():
        for fb in (i.get("settings") or {}).get("fallbacks") or []:
            if fb.get("dest") in (8081, 8082):
                out.append(fb["xver"])
    return out


def test_nginx_fallbacks_send_proxy_protocol_only_when_nginx_expects_it(tmp_path, monkeypatch):
    _vhost(tmp_path, monkeypatch, proxy=True)
    on = _nginx_fallbacks(_build(monkeypatch))
    assert on and set(on) == {1}
    _vhost(tmp_path, monkeypatch, proxy=False)
    off = _nginx_fallbacks(_build(monkeypatch))
    assert off and set(off) == {0}


def test_inbounds_behind_nginx_trust_only_the_node_proxy_header(tmp_path, monkeypatch):
    _vhost(tmp_path, monkeypatch, proxy=True)
    inb = _build(monkeypatch)
    for tag in ("vless-ws", "vless-gr", "vless-xh", "vless-hu"):
        assert inb[tag]["streamSettings"]["sockopt"]["trustedXForwardedFor"] == ["X-GRVPN-Proxy"]


def test_trojan_fallback_hop_keeps_the_client_address(tmp_path, monkeypatch):
    _vhost(tmp_path, monkeypatch, proxy=True)
    inb = _build(monkeypatch)
    assert inb["trojan-tcp"]["streamSettings"]["sockopt"]["acceptProxyProtocol"] is True
    front = inb["front-tls-443"]["settings"]["fallbacks"]
    assert {"dest": xray_config.local_port("trojan", "tcp"), "xver": 1} in front


def test_reality_loopback_hops_carry_the_client_address(tmp_path, monkeypatch):
    _vhost(tmp_path, monkeypatch, proxy=True)
    hop = {"privateKey": "a" * 43, "publicKey": "b" * 43, "shortIds": ["a1b2"], "serverNames": ["vpn.test"]}
    inb = _build(monkeypatch, {"tcp": dict(hop), "xhttp": dict(hop)})
    assert inb["reality-tcp"]["streamSettings"]["realitySettings"]["xver"] == 1
    assert inb["reality-xhttp"]["streamSettings"]["sockopt"]["acceptProxyProtocol"] is True
    assert inb["front-tls-443"]["streamSettings"]["sockopt"]["acceptProxyProtocol"] is True


def _reset_presence():
    limits._seen.clear()
    sessions._xray_known.clear()


def test_connected_user_stays_online_while_socket_is_open():
    _reset_presence()
    old = time.time() - limits.ONLINE_WINDOW_SEC - 5
    limits._seen["a1"] = {"203.0.113.7": old}
    assert not limits.is_live("a1", "203.0.113.7")
    limits._refresh_from_sockets(time.time(), {"203.0.113.7"})
    assert limits.is_live("a1", "203.0.113.7")


def test_user_goes_offline_after_socket_closes():
    _reset_presence()
    limits._seen["a1"] = {"203.0.113.7": time.time() - limits.ONLINE_WINDOW_SEC - 5}
    limits._refresh_from_sockets(time.time(), {"198.51.100.1"})
    assert not limits.is_live("a1", "203.0.113.7")


def test_measured_traffic_keeps_cdn_user_online():
    _reset_presence()
    limits._seen["a1"] = {"198.51.100.9": time.time() - limits.ONLINE_WINDOW_SEC - 5}
    limits.touch(["a1"])
    assert limits.is_live("a1", "198.51.100.9")


def test_session_row_survives_quiet_access_log_while_live(monkeypatch):
    _reset_presence()
    now = time.time()
    line = time.strftime("%Y/%m/%d %H:%M:%S", time.localtime(now)) + " from 203.0.113.7:5000 accepted tcp:x.com:443 [vless-ws >> direct] email: a1"
    monkeypatch.setattr(sessions, "ACCESS_LOGS", ("x",))
    monkeypatch.setattr(sessions, "_tail", lambda p: [line])
    limits._seen["a1"] = {"203.0.113.7": now}
    assert [r["ip"] for r in sessions._xray_sessions(now)] == ["203.0.113.7"]
    monkeypatch.setattr(sessions, "_tail", lambda p: [])
    assert [r["ip"] for r in sessions._xray_sessions(now + 30)] == ["203.0.113.7"]
    limits._seen["a1"] = {"203.0.113.7": now - limits.ONLINE_WINDOW_SEC - 5}
    assert sessions._xray_sessions(now + 30) == []
