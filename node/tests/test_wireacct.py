"""Regression tests for durable client-leg accounting hooks."""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from agent.services import wireacct  # noqa: E402


def test_ensure_revalidates_hooks_after_firewall_reload(monkeypatch):
    calls: list[tuple[str, ...]] = []

    def fake_sh(cmd):
        calls.append(tuple(cmd))
        return 0

    monkeypatch.setattr(wireacct.shutil, "which", lambda name: "/usr/sbin/iptables")
    monkeypatch.setattr(wireacct, "_sh", fake_sh)
    monkeypatch.setattr(wireacct, "_chain_exists", lambda chain: True)
    monkeypatch.setattr(wireacct, "_add_counter_rules", lambda *args: None)
    wireacct._ready = True

    assert wireacct.ensure() is True
    assert ("iptables", "-C", "INPUT", "-j", wireacct.CHAIN_IN) in calls
    assert ("iptables", "-C", "OUTPUT", "-j", wireacct.CHAIN_OUT) in calls

def test_counter_rules_exclude_loopback(monkeypatch):
    """The proxy hop (nginx <-> xray over lo) must never be billed as client
    traffic — that inflated remote-node usage ~1.5x."""
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireacct, "_sh", lambda cmd: calls.append(tuple(cmd)) or 0)

    wireacct._add_counter_rules("IN_C", "OUT_C", [443], [5667])

    assert calls, "no rules were added"
    for cmd in calls:
        if "-A" not in cmd:
            continue
        if cmd[2] == "IN_C":
            assert cmd[3:6] == ("!", "-i", "lo")
        else:
            assert cmd[3:6] == ("!", "-o", "lo")


def test_legacy_chains_without_loopback_exclusion_are_rebuilt(monkeypatch):
    monkeypatch.setattr(
        wireacct,
        "_rules",
        lambda chain: "-N IN_C\n-A IN_C -p tcp -m multiport --dports 443\n",
    )
    assert wireacct._needs_rebuild("IN_C", "OUT_C") is True

    monkeypatch.setattr(
        wireacct,
        "_rules",
        lambda chain: (
            "-A IN_C ! -i lo -m addrtype ! --src-type LOCAL -p tcp -m multiport --dports 443\n"
            if chain == "IN_C"
            else "-A OUT_C ! -o lo -m addrtype ! --dst-type LOCAL -p tcp -m multiport --sports 443\n"
        ),
    )
    assert wireacct._needs_rebuild("IN_C", "OUT_C") is False


def test_counter_rules_exclude_node_local_hops(monkeypatch):
    """nginx -> stunnel -> xray hops over the node's OWN public IP must not be
    billed as client traffic: that counted one 34 MB download ~3x."""
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireacct, "_sh", lambda cmd: calls.append(tuple(cmd)) or 0)
    monkeypatch.setattr(wireacct, "_addrtype_ok", lambda: True)

    wireacct._add_counter_rules("IN_C", "OUT_C", [443], [5667])

    added = [c for c in calls if "-A" in c]
    assert added
    for cmd in added:
        assert "addrtype" in cmd
        want = "--src-type" if cmd[2] == "IN_C" else "--dst-type"
        i = cmd.index(want)
        assert cmd[i - 1] == "!" and cmd[i + 1] == "LOCAL"


def test_rules_fall_back_when_addrtype_missing(monkeypatch):
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireacct, "_sh", lambda cmd: calls.append(tuple(cmd)) or 0)
    monkeypatch.setattr(wireacct, "_addrtype_ok", lambda: False)

    wireacct._add_counter_rules("IN_C", "OUT_C", [443], [])

    assert calls and all("addrtype" not in c for c in calls)


def test_chains_without_addrtype_exclusion_are_rebuilt(monkeypatch):
    monkeypatch.setattr(wireacct, "_addrtype_ok", lambda: True)
    monkeypatch.setattr(
        wireacct,
        "_rules",
        lambda chain: "-A IN_C ! -i lo -p tcp -m multiport --dports 443\n",
    )
    assert wireacct._needs_rebuild("IN_C", "OUT_C") is True

    monkeypatch.setattr(
        wireacct,
        "_rules",
        lambda chain: (
            "-A IN_C ! -i lo -m addrtype ! --src-type LOCAL -p tcp -m multiport --dports 443\n"
            if chain == "IN_C"
            else "-A OUT_C ! -o lo -m addrtype ! --dst-type LOCAL -p tcp -m multiport --sports 443\n"
        ),
    )
    assert wireacct._needs_rebuild("IN_C", "OUT_C") is False
