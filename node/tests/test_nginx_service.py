"""Nginx recovery must revive stopped units without applying invalid config."""
from __future__ import annotations

from types import SimpleNamespace

from agent.services import nginx


def test_restart_uses_reload_or_restart_after_valid_config(monkeypatch):
    calls: list[list[str]] = []

    def run(command, **_kwargs):
        calls.append(command)
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(nginx.subprocess, "run", run)

    nginx.restart()

    assert calls == [
        ["nginx", "-t"],
        ["systemctl", "reload-or-restart", "nginx"],
    ]


def test_restart_does_not_apply_invalid_config(monkeypatch):
    calls: list[list[str]] = []

    def run(command, **_kwargs):
        calls.append(command)
        return SimpleNamespace(returncode=1)

    monkeypatch.setattr(nginx.subprocess, "run", run)

    nginx.restart()

    assert calls == [["nginx", "-t"]]