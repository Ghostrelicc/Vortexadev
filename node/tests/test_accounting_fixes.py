"""Accounting fixes: bounded reset credit + kernel-counter SSH ledger."""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from agent import sshreport  # noqa: E402
from agent.counter_delta import delta_since  # noqa: E402


def test_reset_credits_only_a_plausible_interval():
    # Xray resets on a config push. A small post-reset value is real traffic…
    assert delta_since(500, 10_000, max_credit=1_000) == 500
    # …but a large one is pre-reset residue and must not inflate usage
    # (this is the "sometimes 12 MB more" over-count).
    assert delta_since(12 * 1024 * 1024, 20 * 1024 * 1024, max_credit=1_000) == 0
    # Forward motion is untouched by the bound.
    assert delta_since(50_000, 10_000, max_credit=1_000) == 40_000


def test_ssh_kernel_ledger_accumulates_and_survives_rule_rebuild(tmp_path, monkeypatch):
    from agent.services import marks

    monkeypatch.setattr(sshreport, "KERNEL_STATE", tmp_path / "ssh.json")
    sshreport._life.clear()
    sshreport._base.clear()
    sshreport._loaded[0] = True

    readings = [
        {"alice": (1_000, 200)},
        {"alice": (5_000, 900)},
        # Panel push rebuilt the mangle rules: counters restart from zero.
        {"alice": (300, 50)},
    ]
    monkeypatch.setattr(marks, "ssh_byte_totals", lambda: readings.pop(0))

    assert sshreport.kernel_cumulative() == {}                     # baseline only
    assert sshreport.kernel_cumulative() == {"alice": (4_000, 700)}
    # The rebuild is a reset, not a loss: the ledger keeps climbing.
    assert sshreport.kernel_cumulative() == {"alice": (4_300, 750)}


def test_ssh_kernel_ledger_is_silent_when_marks_are_unavailable(monkeypatch):
    from agent.services import marks

    monkeypatch.setattr(marks, "ssh_byte_totals", dict)
    assert sshreport.kernel_cumulative() == {}


def test_ssh_cumulative_usage_feeds_daily_quota(monkeypatch):
    from agent.services import enforce, sshsess

    sshreport._quota_base.clear()
    readings = [{"alice": (1_000, 200)}, {"alice": (1_600, 500)}]
    monkeypatch.setattr(sshsess, "sample", list)
    monkeypatch.setattr(sshsess, "accumulate", lambda rows: None)
    monkeypatch.setattr(sshsess, "cumulative", lambda: readings.pop(0))
    monkeypatch.setattr(sshsess, "ips_by_user", lambda rows: {})
    monkeypatch.setattr(sshreport, "kernel_cumulative", dict)
    accrued = []
    monkeypatch.setattr(enforce, "accrue", lambda delta: accrued.append(delta))
    cfg = type("Cfg", (), {"node_id": "n1"})()

    sshreport._payload(cfg)
    sshreport._payload(cfg)
    assert accrued == [{"alice": {"down": 600, "up": 300}}]
