"""Regression tests for xray_stats.sample() availability semantics.

Covers the fix: `available` must reflect only whether _query() succeeded,
NOT whether we already had a baseline sample. See task description for full
context.
"""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent import xray_stats  # noqa: E402


def _reset_state() -> None:
    xray_stats._prev.clear()
    xray_stats._prev_up.clear()
    xray_stats._prev_down.clear()
    xray_stats._dir["up"] = None
    xray_stats._dir["down"] = None
    xray_stats._pending.clear()
    xray_stats._pending_seen.clear()
    xray_stats._last_uplink_at.clear()


class XrayStatsAvailabilityTests(unittest.TestCase):
    def setUp(self) -> None:
        _reset_state()

    def test_first_beat_after_restart_is_available_but_empty(self) -> None:
        """Brand-new agent: first beat reports available=True, online=[]."""
        per_dir = {"alice@x": {"up": 5_000_000, "down": 10_000_000}}
        with mock.patch.object(xray_stats, "_query", return_value=(per_dir, 5_000_000, 10_000_000)):
            out = xray_stats.sample()
        self.assertTrue(out["available"], "first-sample-after-restart must not be reported as unavailable")
        self.assertEqual(out["online"], [], "no baseline => nobody counts as online this round")
        self.assertEqual(out["upDelta"], 0)
        self.assertEqual(out["downDelta"], 0)

    def test_second_beat_reports_real_online_users_and_deltas(self) -> None:
        first = {"alice@x": {"up": 1_000, "down": 2_000}}
        with mock.patch.object(xray_stats, "_query", return_value=(first, 1_000, 2_000)):
            xray_stats.sample()
        second = {"alice@x": {"up": 1_000 + 8_000, "down": 2_000 + 16_000}}
        with mock.patch.object(xray_stats, "_query", return_value=(second, 9_000, 18_000)):
            out = xray_stats.sample()
        self.assertTrue(out["available"])
        self.assertEqual(out["online"], ["alice@x"])
        self.assertEqual(out["delta"]["alice@x"], 8_000 + 16_000)
        self.assertEqual(out["deltaUp"]["alice@x"], 8_000)
        self.assertEqual(out["deltaDown"]["alice@x"], 16_000)
        self.assertEqual(out["upDelta"], 8_000)
        self.assertEqual(out["downDelta"], 16_000)

    def test_query_failure_is_the_only_unavailable_path(self) -> None:
        with mock.patch.object(xray_stats, "_query", return_value=({}, 0, 0)):
            out = xray_stats.sample()
        self.assertFalse(out["available"])
        self.assertEqual(out["online"], [])

    def test_below_threshold_movement_is_not_online(self) -> None:
        first = {"bob@x": {"up": 100, "down": 100}}
        with mock.patch.object(xray_stats, "_query", return_value=(first, 100, 100)):
            xray_stats.sample()
        # Total delta = 200 bytes < ONLINE_MIN_BYTES (1024)
        second = {"bob@x": {"up": 200, "down": 200}}
        with mock.patch.object(xray_stats, "_query", return_value=(second, 200, 200)):
            out = xray_stats.sample()
        self.assertTrue(out["available"])
        self.assertEqual(out["online"], [])

    def test_removed_user_does_not_recredit_remaining_users(self) -> None:
        first = {
            "alice@x": {"up": 1_000, "down": 2_000},
            "bob@x": {"up": 5_000_000, "down": 10_000_000},
        }
        with mock.patch.object(xray_stats, "_query", return_value=(first, 5_001_000, 10_002_000)):
            xray_stats.sample()
        # Bob disappears without Alice moving. Aggregate counters fall by MB,
        # but this is account churn, not new traffic or an Xray restart.
        second = {"alice@x": {"up": 1_000, "down": 2_000}}
        with mock.patch.object(xray_stats, "_query", return_value=(second, 1_000, 2_000)):
            out = xray_stats.sample()
        self.assertEqual(out["upDelta"], 0)
        self.assertEqual(out["downDelta"], 0)
        self.assertEqual(out["delta"], {})

    def test_reconcile_never_credits_more_than_exact_wire_bytes(self) -> None:
        raw = {
            "available": True,
            "online": ["alice"],
            "delta": {"alice": 250_000_000},
            "deltaUp": {"alice": 10_000_000},
            "deltaDown": {"alice": 240_000_000},
            "deltaByProto": {"alice": {"xray": 250_000_000}},
            "upDelta": 10_000_000,
            "downDelta": 240_000_000,
        }
        out = xray_stats.reconcile(raw, wire_down_delta=40_000_000, wire_up_delta=2_000_000)
        self.assertEqual(out["deltaDown"], {"alice": 40_000_000})
        self.assertEqual(out["deltaUp"], {"alice": 2_000_000})
        self.assertEqual(out["delta"], {"alice": 42_000_000})

    def test_zero_wire_interval_banks_raw_bytes_instead_of_inflating(self) -> None:
        raw = {
            "available": True,
            "online": ["alice"],
            "delta": {"alice": 210_000_000},
            "deltaUp": {"alice": 0},
            "deltaDown": {"alice": 210_000_000},
            "deltaByProto": {"alice": {"xray": 210_000_000}},
            "upDelta": 0,
            "downDelta": 210_000_000,
        }
        held = xray_stats.reconcile(raw, wire_down_delta=0, wire_up_delta=0)
        self.assertEqual(held["delta"], {})
        self.assertEqual(held["downDelta"], 0)

        caught_up = xray_stats.reconcile(
            {**raw, "delta": {}, "deltaUp": {}, "deltaDown": {}, "deltaByProto": {}, "online": ["alice"]},
            wire_down_delta=40_000_000,
            wire_up_delta=0,
        )
        self.assertEqual(caught_up["delta"], {"alice": 40_000_000})

    def test_disconnected_user_never_receives_later_wire_bytes(self) -> None:
        raw = {
            "available": True, "online": ["alice"],
            "delta": {"alice": 20_000_000}, "deltaUp": {},
            "deltaDown": {"alice": 20_000_000},
            "deltaByProto": {"alice": {"xray": 20_000_000}},
            "upDelta": 0, "downDelta": 20_000_000,
        }
        with mock.patch.object(xray_stats.time, "monotonic", return_value=100.0):
            xray_stats.reconcile(raw, wire_down_delta=0, wire_up_delta=0)
        stopped = {
            "available": True, "online": [], "delta": {}, "deltaUp": {},
            "deltaDown": {}, "deltaByProto": {}, "upDelta": 0, "downDelta": 0,
        }
        with mock.patch.object(xray_stats.time, "monotonic", return_value=131.0):
            out = xray_stats.reconcile(stopped, wire_down_delta=50_000_000, wire_up_delta=0)
        self.assertEqual(out["delta"], {})
        self.assertNotIn("alice", xray_stats._pending)


if __name__ == "__main__":
    unittest.main()
