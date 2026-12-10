"""xHTTP mode/path/inbound synchronisation regression tests.

A profile whose `mode=` and `path=` belong to different Xray inbounds is served
by the wrong upstream — or falls through to nginx `location /` (the SSH bridge)
— and the client reports "unexpected response version. Expecting 0 but actually
111". These tests pin the mapping across the client URI, the profile metadata,
the nginx template and the node's Xray inbound table.
"""
from __future__ import annotations

import base64
import importlib.util
import json
import pathlib
import re
import sys
from urllib.parse import parse_qs, urlsplit

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


# main.py pulls in the whole FastAPI app, so the mapping + guard live in a
# dependency-free module that both main.py and these tests import.
agent = _load("_xhttp_routes", "backend/agent/xhttp_routes.py")
xray_config = _load("_node_xray_config", "node/agent/services/xray_config.py")
MAIN = (ROOT / "backend/agent/main.py").read_text(encoding="utf-8")

MODES = ("stream-up", "stream-one", "packet-up", "auto")

EXPECTED = {
    ("vless", "stream-up"): "/download",
    ("vless", "stream-one"): "/playback",
    ("vless", "packet-up"): "/metrics",
    ("vless", "auto"): "/gateway",
    ("vmess", "stream-up"): "/upload",
    ("vmess", "stream-one"): "/video",
    ("vmess", "packet-up"): "/telemetry",
    ("vmess", "auto"): "/edge",
    ("trojan", "stream-up"): "/content",
    ("trojan", "stream-one"): "/manifest",
    ("trojan", "packet-up"): "/collect",
    ("trojan", "auto"): "/relay",
}

ALL = list(EXPECTED)


@pytest.mark.parametrize("proto,mode", ALL)
def test_path_table(proto, mode):
    assert agent.xhttp_path(proto, mode) == EXPECTED[(proto, mode)]


@pytest.mark.parametrize("mode", MODES)
def test_profile_mode_is_never_collapsed(mode):
    assert agent.xhttp_profile_mode(mode) == mode


@pytest.mark.parametrize("raw", ["", "   ", "bogus", None])
def test_invalid_mode_falls_back_to_stream_up(raw):
    assert agent.xhttp_profile_mode(raw or "") == "stream-up"


def test_link_builders_pass_the_mode_into_the_path_lookup():
    # _xray_uri()/_vmess_link_tcp() used to drop `mode`, so a packet-up link
    # carried the stream-up path.
    assert 'path = _xray_path(proto, network, mode)' in MAIN
    assert 'path = _xray_path("vmess", network, mode)' in MAIN
    assert 'path = _xray_path(proto, network)\n' not in MAIN
    assert 'path = _xray_path("vmess", network)\n' not in MAIN


def test_profile_generation_is_guarded_against_drift():
    assert "assert_xhttp_consistent(proto," in MAIN


def test_main_uses_the_shared_mode_normaliser():
    assert "_xhttp_profile_mode_impl(mode)" in MAIN


@pytest.mark.parametrize("proto,mode", ALL)
def test_route_maps_to_the_right_inbound_and_port(proto, mode):
    r = agent.xhttp_route(proto, mode)
    assert r["mode"] == mode
    assert r["path"] == EXPECTED[(proto, mode)]
    suffix = r["inboundTag"].rsplit("-", 1)[1]
    # node-side truth
    assert xray_config.XHTTP_KIND_MODES[suffix] == mode
    assert xray_config.path_for(proto, suffix) == r["path"]
    assert xray_config.local_port(proto, suffix) == r["port"]


def test_vless_ports():
    assert [agent.xhttp_route("vless", m)["port"] for m in MODES] == [10012, 10052, 10062, 10072]


@pytest.mark.parametrize("proto,mode", ALL)
def test_assert_rejects_drift(proto, mode):
    agent.assert_xhttp_consistent(proto, mode, EXPECTED[(proto, mode)])
    wrong = "/download" if EXPECTED[(proto, mode)] != "/download" else "/metrics"
    with pytest.raises(ValueError):
        agent.assert_xhttp_consistent(proto, mode, wrong)


@pytest.mark.parametrize("proto,mode", ALL)
def test_nginx_routes_path_to_the_matching_upstream(proto, mode):
    tpl = (ROOT / "backend/nginx/panel.conf.tpl").read_text()
    r = agent.xhttp_route(proto, mode)
    m = re.search(
        r"location\s+(?:=|\^~)\s+%s(?:\s|\{)[\s\S]{0,300}?proxy_pass\s+http://([^;\s]+)"
        % re.escape(r["path"]),
        tpl,
    )
    assert m, f"no nginx location for {r['path']}"
    assert m.group(1) == r["upstream"]
    assert f"upstream {r['upstream']} " in tpl


@pytest.mark.parametrize("proto,mode", ALL)
def test_no_xhttp_profile_can_fall_through_to_root_location(proto, mode):
    """Every mode resolves to an explicit path with its own nginx location, so
    no valid xHTTP request can reach the SSH `location /` fallback."""
    tpl = (ROOT / "backend/nginx/panel.conf.tpl").read_text()
    path = agent.xhttp_route(proto, mode)["path"]
    assert path not in ("", "/")
    assert re.search(r"location\s+(?:=|\^~)\s+%s(?:\s|\{)" % re.escape(path), tpl)


def test_root_location_stays_the_ssh_bridge():
    tpl = (ROOT / "backend/nginx/panel.conf.tpl").read_text()
    assert "location / " in tpl or "location / {" in tpl


@pytest.mark.parametrize("mode", MODES)
def test_node_inbound_uses_its_own_mode(mode):
    users = [{"accountId": "a1", "uuid": "11111111-1111-1111-1111-111111111111",
              "transports": ["xhttp"], "xhttpMode": "stream-up"}]
    cfg = xray_config.build(users, {"xhttpMode": "stream-up"}) if hasattr(xray_config, "build") else None
    if cfg is None:
        pytest.skip("no build() entrypoint")
    ins = {i["tag"]: i for i in cfg["inbounds"]}
    suffix = [k for k, v in xray_config.XHTTP_KIND_MODES.items() if v == mode][0]
    inb = ins[f"vless-{suffix}"]
    assert inb["streamSettings"]["xhttpSettings"]["mode"] == mode
    assert inb["streamSettings"]["xhttpSettings"]["path"] == EXPECTED[("vless", mode)]
    assert inb["port"] == xray_config.local_port("vless", suffix)
