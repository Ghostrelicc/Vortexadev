"""Regression tests for heartbeat fallback VPN byte accounting."""
from __future__ import annotations

import asyncio
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from agent import heartbeat  # noqa: E402


def _reset(monkeypatch) -> None:
    monkeypatch.setattr(heartbeat, "_last_user_set", [None])
    monkeypatch.setattr(heartbeat, "_identity_cache", {})
    monkeypatch.setattr(heartbeat, "_known_ssh_ids", {})
    monkeypatch.setattr(heartbeat, "_known_zivpn_ids", {})
    heartbeat._last.clear()
    heartbeat._last.update(rx=1_000, tx=2_000, ts=1.0)
    for key in heartbeat._VPN_KEYS:
        heartbeat._vpn[key] = 0
    heartbeat._vpn["users"] = {}
    monkeypatch.setattr(heartbeat, "_save_vpn_state", lambda: None)
    monkeypatch.setattr(heartbeat.time, "monotonic", lambda: 2.0)
    monkeypatch.setattr(heartbeat, "_physical_totals", lambda: (9_000, 14_000))
    monkeypatch.setattr(heartbeat, "_socket_breakdown", lambda agent_port=None: {"ssh": 0, "zivpn": 0, "other": 1})
    monkeypatch.setattr(heartbeat.xray_stats, "sample", lambda: {"available": False, "online": [], "delta": {}, "upDelta": 0, "downDelta": 0})
    monkeypatch.setattr(heartbeat, "_ssh_user_deltas", lambda: ({}, {}, {}, {}))
    monkeypatch.setattr(heartbeat, "_accrue_user_vpn_totals", lambda *args, **kwargs: False)
    monkeypatch.setattr(heartbeat.session_probe, "sample", lambda online=None: [])
    monkeypatch.setattr(heartbeat, "_nic_report", lambda: [])
    monkeypatch.setattr(heartbeat, "_active_ips", lambda: {})
    monkeypatch.setattr(heartbeat, "_install_domains", lambda: {"vpnDomain": "", "panelDomain": ""})
    monkeypatch.setattr(heartbeat, "drain_events", lambda: [])
    # A pushed Xray account plus a live client socket is the evidence the
    # fallback paths require before they may bill any bytes.
    monkeypatch.setattr(heartbeat, "_known_xray_ids", {"acct-1": "alice"})


def test_proto_leg_fallback_keeps_client_leg_deltas(monkeypatch):
    _reset(monkeypatch)
    heartbeat._last.update(xray_cdn=1_000, xray_cup=2_000)
    monkeypatch.setattr(heartbeat, "_client_leg_protocol_totals", lambda: {"xray": (5_000, 8_000)})
    monkeypatch.setattr(heartbeat, "_client_leg_totals", lambda: None)

    out = asyncio.run(heartbeat.snapshot())

    assert out["rxBytes"] == 6_000  # rx = customer upload
    assert out["txBytes"] == 4_000  # tx = customer download
    assert out["xrayRxBytes"] == 6_000
    assert out["xrayTxBytes"] == 4_000


def test_aggregate_client_leg_fallback_keeps_both_directions(monkeypatch):
    _reset(monkeypatch)
    heartbeat._last.update(cdn=10_000, cup=20_000)
    monkeypatch.setattr(heartbeat, "_client_leg_protocol_totals", lambda: None)
    monkeypatch.setattr(heartbeat, "_client_leg_totals", lambda: (18_000, 32_000))

    out = asyncio.run(heartbeat.snapshot())

    assert out["rxBytes"] == 12_000
    assert out["txBytes"] == 8_000


def test_raw_nic_counters_are_never_billed_as_vpn_usage(monkeypatch):
    _reset(monkeypatch)
    monkeypatch.setattr(heartbeat, "_client_leg_protocol_totals", lambda: None)
    monkeypatch.setattr(heartbeat, "_client_leg_totals", lambda: None)

    out = asyncio.run(heartbeat.snapshot())

    # NIC counters include apt, heartbeats and backups: never customer usage.
    assert out["rxBytes"] == 0
    assert out["txBytes"] == 0


def test_xray_session_probe_contributes_to_real_online_count(monkeypatch):
    _reset(monkeypatch)
    monkeypatch.setattr(heartbeat.xray_stats, "sample", lambda: {
        "available": True,
        "online": [],
        "delta": {},
        "deltaUp": {},
        "deltaDown": {},
        "deltaByProto": {},
        "upDelta": 0,
        "downDelta": 0,
    })
    monkeypatch.setattr(heartbeat, "_client_leg_protocol_totals", lambda: {"xray": (1_000, 2_000), "ssh": (0, 0), "zivpn": (0, 0)})
    monkeypatch.setattr(heartbeat.session_probe, "sample", lambda online=None: [
        {"user": "alice", "ip": "203.0.113.9", "protocol": "vless", "transport": "xhttp", "service": "xray", "since": 1},
    ])

    out = asyncio.run(heartbeat.snapshot())

    assert out["vpnSessions"] == 1
    assert out["onlineUsers"] == ["alice"]
    assert out["sessions"][0]["user"] == "alice"


def test_directional_user_totals_only_grow_their_own_counter(monkeypatch):
    # Grab the REAL accrual before _reset() stubs it out for snapshot() tests,
    # otherwise this test exercised the stub and asserted nothing.
    accrue = heartbeat._accrue_user_vpn_totals
    _reset(monkeypatch)
    accrue(
        {"alice": {"xray": 150}}, {"alice": 150},
        {"alice": 100}, {"alice": 50},
    )
    accrue(
        {"alice": {"xray": 25}}, {"alice": 25},
        {"alice": 25}, {"alice": 0},
    )

    # Measured directions are credited verbatim — no share of the combined
    # figure, so download can never absorb upload bytes (or SSH bytes).
    assert heartbeat._user_vpn_directional_totals()["alice"] == {"down": 125, "up": 50}


def test_ssh_bytes_never_shift_the_vpn_direction_split(monkeypatch):
    accrue = heartbeat._accrue_user_vpn_totals
    _reset(monkeypatch)
    # This beat moved 40 MiB of Xray (30 down / 10 up) and 32 MiB of SSH, which
    # is billed by its own cumulative channel. Only the Xray split may land here.
    accrue(
        {"alice": {"xray": 40, "ssh": 32, "zivpn": 0}},
        {"alice": 72},
        {"alice": 30},
        {"alice": 10},
    )
    assert heartbeat._user_vpn_directional_totals()["alice"] == {"down": 30, "up": 10}

