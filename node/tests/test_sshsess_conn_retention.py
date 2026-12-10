"""Regression test for SSH over-billing on remote nodes.

`accumulate()` used to forget a connection's baseline the moment the socket was
absent from ONE sample. `ss` can transiently miss a live socket, and the next
sample then treated the same connection as brand-new and credited its whole
cumulative counter a second time — 29 MB of real traffic billed as ~41 MB.
Baselines are now retained for a grace window, so a missed sample credits
nothing extra.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent.services import sshsess  # noqa: E402


def _reset() -> None:
    sshsess._usage_loaded[0] = True
    sshsess._conns.clear()
    sshsess._pending.clear()
    sshsess._cum.clear()


def _row(down: int, up: int) -> dict:
    return {"user": "ibrahim", "login": "grvpn-ibrahim", "local": "10.0.0.1:22",
            "peer": "203.0.113.7:51000", "down": down, "up": up}


def test_missed_sample_does_not_rebill_the_connection(monkeypatch):
    _reset()
    monkeypatch.setattr(sshsess, "_usage_save", lambda: None)
    sshsess.accumulate([_row(10_000, 1_000)])
    sshsess.accumulate([])              # socket transiently missing
    sshsess.accumulate([_row(12_000, 1_200)])
    assert sshsess.cumulative()["ibrahim"] == (12_000, 1_200)


def test_reused_tuple_after_retention_window_counts_fresh(monkeypatch):
    _reset()
    monkeypatch.setattr(sshsess, "_usage_save", lambda: None)
    sshsess.accumulate([_row(10_000, 1_000)])
    # Age the baseline past the retention window, then a new connection reuses
    # the same 4-tuple and starts from a low counter.
    for v in sshsess._conns.values():
        v[2] -= sshsess._CONN_RETAIN_S + 60
    sshsess.accumulate([])              # prunes the stale baseline
    sshsess.accumulate([_row(500, 50)])
    assert sshsess.cumulative()["ibrahim"] == (10_500, 1_050)
