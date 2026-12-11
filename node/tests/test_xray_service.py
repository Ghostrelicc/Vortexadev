"""Xray update health waits through systemd's normal restart window."""
from __future__ import annotations

from agent.services import xray


def test_wait_until_up_accepts_delayed_restart(monkeypatch):
    states = iter((False, False, True))
    monkeypatch.setattr(xray, "is_up", lambda: next(states))
    monkeypatch.setattr(xray.time, "sleep", lambda _seconds: None)

    assert xray.wait_until_up(timeout=12) is True


def test_wait_until_up_still_rejects_persistent_failure(monkeypatch):
    clock = iter((0.0, 0.0, 13.0))
    monkeypatch.setattr(xray, "is_up", lambda: False)
    monkeypatch.setattr(xray.time, "monotonic", lambda: next(clock))
    monkeypatch.setattr(xray.time, "sleep", lambda _seconds: None)

    assert xray.wait_until_up(timeout=12) is False


def test_repair_startup_restarts_after_unit_repair(monkeypatch):
    calls = []
    monkeypatch.setattr(xray, "ensure_privileges", lambda: True)
    monkeypatch.setattr(xray, "ensure_log_paths", lambda: calls.append("logs"))
    monkeypatch.setattr(xray, "is_up", lambda: True)
    monkeypatch.setattr(
        xray.subprocess, "run",
        lambda cmd, check=False, capture_output=False: calls.append(cmd),
    )

    xray.repair_startup()

    assert calls == [
        "logs",
        ["systemctl", "enable", "xray"],
        ["systemctl", "restart", "xray"],
    ]


def test_repair_startup_leaves_healthy_unchanged_unit_running(monkeypatch):
    calls = []
    monkeypatch.setattr(xray, "ensure_privileges", lambda: False)
    monkeypatch.setattr(xray, "ensure_log_paths", lambda: calls.append("logs"))
    monkeypatch.setattr(xray, "is_up", lambda: True)
    monkeypatch.setattr(
        xray.subprocess, "run",
        lambda cmd, check=False, capture_output=False: calls.append(cmd),
    )

    xray.repair_startup()

    assert calls == ["logs"]


def test_ensure_privileges_reloads_even_when_override_is_unchanged(monkeypatch, tmp_path):
    calls = []
    override = tmp_path / "99-autoscript-tuning.conf"
    override.write_text(xray._XRAY_OVERRIDE_BODY)
    monkeypatch.setattr(xray, "ensure_log_paths", lambda: None)
    monkeypatch.setattr(xray.os, "geteuid", lambda: 0)
    monkeypatch.setattr(xray.shutil, "which", lambda _name: "/usr/bin/systemctl")
    monkeypatch.setattr(xray, "_XRAY_OVERRIDE", override)
    monkeypatch.setattr(xray, "_XRAY_OVERRIDE_DIR", tmp_path)
    monkeypatch.setattr(xray, "ensure_unit", lambda: False)
    monkeypatch.setattr(
        xray.subprocess, "run",
        lambda cmd, check=False, capture_output=False: calls.append(cmd),
    )

    assert xray.ensure_privileges() is False
    assert calls == [["systemctl", "daemon-reload"]]


def test_ensure_unit_recreates_missing_service_file(monkeypatch, tmp_path):
    """`xray version` works but systemd says the unit does not exist."""
    calls = []
    unit = tmp_path / "xray.service"
    monkeypatch.setattr(xray.shutil, "which", lambda _name: "/usr/local/bin/xray")
    monkeypatch.setattr(xray, "_XRAY_UNIT", unit)
    monkeypatch.setattr(xray, "_XRAY_UNIT_ALT", ())
    monkeypatch.setattr(
        xray.subprocess, "run",
        lambda cmd, check=False, capture_output=False: calls.append(cmd),
    )

    assert xray.ensure_unit() is True
    assert "ExecStart=/usr/local/bin/xray run" in unit.read_text()
    assert ["systemctl", "daemon-reload"] in calls
    assert ["systemctl", "enable", "xray"] in calls


def test_ensure_unit_keeps_existing_service_file(monkeypatch, tmp_path):
    unit = tmp_path / "xray.service"
    unit.write_text("[Service]\nExecStart=/opt/xray\n")
    monkeypatch.setattr(xray.shutil, "which", lambda _name: "/usr/local/bin/xray")
    monkeypatch.setattr(xray, "_XRAY_UNIT", unit)
    monkeypatch.setattr(xray, "_XRAY_UNIT_ALT", ())
    monkeypatch.setattr(
        xray.subprocess, "run",
        lambda cmd, check=False, capture_output=False: None,
    )

    assert xray.ensure_unit() is False
    assert unit.read_text() == "[Service]\nExecStart=/opt/xray\n"


def test_xray_override_has_systemd_log_directory_fallback():
    assert "LogsDirectory=xray" in xray._XRAY_OVERRIDE_BODY
    assert "LogsDirectoryMode=0755" in xray._XRAY_OVERRIDE_BODY
    assert "chmod 0600 /var/log/xray/access.log" in xray._XRAY_OVERRIDE_BODY

def test_config_confirmation_survives_agent_restart(monkeypatch, tmp_path):
    monkeypatch.setattr(xray, "CONFIG_STATUS_PATH", tmp_path / "custom-status.json")
    rows = [{"id": "profile", "rev": 44, "error": ""}]
    monkeypatch.setattr(xray, "_pending_status", rows)
    monkeypatch.setattr(xray, "last_config_status", [])
    monkeypatch.setattr(xray, "last_config_warnings", [])
    xray._finalize_status(True)
    assert xray._load_config_status() == [{**rows[0], "ok": True}]

    xray._filter_custom_ports({})
    xray._finalize_status(True)
    assert xray._load_config_status() == []
