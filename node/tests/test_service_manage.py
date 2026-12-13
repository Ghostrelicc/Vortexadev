"""Per-protocol management from the panel (service.manage, node 2.49.0)."""
from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path

import pytest

from agent.services import svcmanage, svcoff, xray, zivpn, wg, mtproto

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "service-manage.sh"


@pytest.fixture()
def off_dir(tmp_path, monkeypatch):
    d = tmp_path / "svc-off"
    d.mkdir()
    monkeypatch.setattr(svcoff, "DIR", d)
    return d


# ── validation ──────────────────────────────────────────────────────────────
def test_ssh_can_never_be_turned_off_or_removed():
    for action in ("uninstall", "disable"):
        assert "cannot be turned off" in svcmanage.validate("ssh", action)
    for action in ("install", "reinstall", "restart"):
        assert svcmanage.validate("ssh", action) == ""


def test_every_new_protocol_supports_every_action():
    for svc in ("xray", "zivpn", "wireguard", "amneziawg", "mtproto"):
        for action in svcmanage.ACTIONS:
            assert svcmanage.validate(svc, action) == ""


def test_unknown_service_or_action_is_refused():
    assert svcmanage.validate("openvpn", "install")
    assert svcmanage.validate("xray", "purge")


def test_a_running_job_blocks_a_second_one(tmp_path, monkeypatch):
    status = tmp_path / "status.json"
    status.write_text(json.dumps({"state": "running", "service": "wireguard",
                                  "action": "install", "startedAt": int(time.time())}))
    monkeypatch.setattr(svcmanage, "STATUS", status)
    res = svcmanage.start("xray", "restart")
    assert res["ok"] is False and res.get("busy") is True


def test_a_stale_running_job_no_longer_blocks(tmp_path, monkeypatch):
    status = tmp_path / "status.json"
    status.write_text(json.dumps({"state": "running", "startedAt": int(time.time()) - 3600}))
    monkeypatch.setattr(svcmanage, "STATUS", status)
    monkeypatch.setattr(svcmanage, "SCRIPT", tmp_path / "missing.sh")
    res = svcmanage.start("xray", "restart")
    assert res.get("busy") is None and "update the node" in res["error"]


# ── the agent never restarts a protocol the admin turned off ────────────────
def test_xray_restart_skipped_when_off(off_dir, monkeypatch):
    calls = []
    monkeypatch.setattr(xray.subprocess, "run", lambda *a, **k: calls.append(a))
    (off_dir / "xray").touch()
    xray.restart()
    xray.repair_startup()
    assert calls == []


def test_zivpn_restart_skipped_when_off(off_dir, monkeypatch):
    calls = []
    monkeypatch.setattr(zivpn.subprocess, "run", lambda *a, **k: calls.append(a))
    (off_dir / "zivpn").touch()
    zivpn.restart()
    assert calls == []


def test_wireguard_flavour_off_is_not_served(off_dir, monkeypatch, tmp_path):
    conf_wg = tmp_path / "wg.conf"; conf_wg.write_text("x")
    conf_awg = tmp_path / "awg.conf"; conf_awg.write_text("x")
    monkeypatch.setitem(wg.KINDS["wg"], "conf", str(conf_wg))
    monkeypatch.setitem(wg.KINDS["awg"], "conf", str(conf_awg))
    monkeypatch.setattr(wg.shutil, "which", lambda _t: "/usr/bin/x")
    assert wg.installed_kinds() == ["wg", "awg"]
    (off_dir / "amneziawg").touch()
    assert wg.installed_kinds() == ["wg"]


def test_mtproto_off_is_not_installed(off_dir, monkeypatch, tmp_path):
    for name in ("UNIT_FILE", "SCRIPT", "ENABLED"):
        p = tmp_path / name; p.write_text("x")
        monkeypatch.setattr(mtproto, name, p)
    assert mtproto.is_installed() is True
    (off_dir / "mtproto").touch()
    assert mtproto.is_installed() is False


def test_ssh_is_never_treated_as_off(off_dir):
    (off_dir / "ssh").touch()
    assert svcoff.is_off("ssh") is False


# ── the shell job itself ────────────────────────────────────────────────────
def run_job(tmp_path, service, action, extra_bins=()):
    bindir = tmp_path / "bin"; bindir.mkdir(exist_ok=True)
    calls = tmp_path / "calls.log"
    for name in ("systemctl", "journalctl", *extra_bins):
        f = bindir / name
        f.write_text('#!/bin/sh\necho "%s $*" >>"%s"\n'
                     'case "$1" in is-active) exit 0;; esac\nexit 0\n' % (name, calls))
        f.chmod(0o755)
    state = tmp_path / "state"
    env = dict(os.environ, PATH="%s:%s" % (bindir, os.environ["PATH"]),
               GRVPN_STATE_DIR=str(state), GRVPN_ENV_FILE=str(tmp_path / "env"),
               GRVPN_NODE_ROOT=str(tmp_path / "root"))
    r = subprocess.run(["bash", str(SCRIPT), service, action], env=env,
                       capture_output=True, text=True, timeout=60)
    status = json.loads((state / "service-manage.json").read_text())
    return r, status, (calls.read_text() if calls.exists() else ""), state


def test_job_refuses_to_remove_ssh(tmp_path):
    r, status, calls, _ = run_job(tmp_path, "ssh", "uninstall")
    assert r.returncode != 0
    assert status["state"] == "failed" and "cannot be turned off" in status["error"]
    assert "disable" not in calls


def test_job_turns_xray_off_and_keeps_it_marked(tmp_path):
    (tmp_path / "env").write_text('INSTALL_WIREGUARD="0"\n')
    r, status, calls, state = run_job(tmp_path, "xray", "disable", extra_bins=("xray",))
    assert r.returncode == 0, r.stdout + r.stderr
    assert status["state"] == "ok"
    assert "systemctl disable --now xray" in calls
    assert (state / "svc-off" / "xray").exists()


def test_job_turns_xray_back_on(tmp_path):
    (tmp_path / "state" / "svc-off").mkdir(parents=True)
    (tmp_path / "state" / "svc-off" / "xray").touch()
    r, status, calls, state = run_job(tmp_path, "xray", "enable", extra_bins=("xray",))
    assert r.returncode == 0, r.stdout + r.stderr
    assert status["state"] == "ok"
    assert "systemctl restart xray" in calls
    assert not (state / "svc-off" / "xray").exists()


def test_job_will_not_turn_on_a_protocol_that_is_not_installed(tmp_path):
    r, status, calls, _ = run_job(tmp_path, "zivpn", "enable")
    if Path("/usr/local/bin/zivpn").exists():
        pytest.skip("host has zivpn")
    assert status["state"] == "failed" and "install it first" in status["error"]


def test_updater_skips_units_turned_off_in_the_panel():
    text = (ROOT / "scripts" / "node-update.sh").read_text()
    assert 'skipping $u (turned off in the panel)' in text
    assert '! -e "$SVC_OFF_DIR/mtproto"' in text



def test_zivpn_replays_single_password_without_restarting(tmp_path, monkeypatch):
    import json
    from agent.services import zivpn

    config = tmp_path / "config.json"
    config.write_text(json.dumps({"listen": ":7300", "auth": {"config": ["old"]}}))
    monkeypatch.setattr(zivpn, "CONFIG", config)
    monkeypatch.setattr(zivpn, "_FW_PORTS", set())
    monkeypatch.setattr(zivpn, "is_up", lambda: True)
    monkeypatch.setattr(zivpn, "wait_until_up", lambda: True)
    calls = []
    monkeypatch.setattr(zivpn, "restart", lambda: calls.append("restart"))
    def firewall(port, old, *, proto, label):
        calls.append((port, proto))
    for _ in range(2):
        zivpn._apply_config([{"password": "assigned"}], {}, firewall)
    assert json.loads(config.read_text())["auth"] == {"mode": "passwords", "config": ["assigned", "assigned"]}
    assert calls == [(7300, "udp"), "restart"]
    zivpn._apply_config([], {}, firewall)
    stored = json.loads(config.read_text())["auth"]["config"]
    assert stored[0] == stored[1] and stored[0].startswith("__grvpn_disabled_")
