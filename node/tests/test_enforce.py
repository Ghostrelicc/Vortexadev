"""Regression tests for enforce._over_quota double-count fix."""
from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import enforce  # noqa: E402

GIB = enforce.GIB


def _reset() -> None:
    enforce._state.clear()
    enforce._loaded[0] = True  # skip disk load
    enforce._blocked.clear()
    enforce._fleet_blocks.clear()


class OverQuotaTests(unittest.TestCase):
    def setUp(self) -> None:
        _reset()

    def test_no_double_count_when_panel_already_absorbed_local(self) -> None:
        """Panel's usedBytes already reflects what this node accrued -> no double count."""
        # This node accrued 3 GiB locally...
        enforce.accrue({"alice": 3 * GIB})
        # ...and the panel's usedBytes echoes back that same 3 GiB (fleet-wide,
        # this node's contribution already ingested).
        user = {"username": "alice", "usedBytes": 3 * GIB, "quotaGb": 5}
        # Real usage is 3 GiB, quota 5 GiB -> must NOT block.
        self.assertEqual(enforce._over_quota(user), "")

    def test_offline_panel_still_enforces_from_local_ledger(self) -> None:
        """Panel unreachable -> node still enforces against its own ledger."""
        enforce.accrue({"bob": 6 * GIB})
        # carry is stale/zero (panel hasn't seen these bytes yet).
        user = {"username": "bob", "usedBytes": 0, "quotaGb": 5}
        self.assertEqual(enforce._over_quota(user), "quota")

    def test_quota_still_fires_at_real_threshold(self) -> None:
        enforce.accrue({"carol": 2 * GIB})
        # Panel reports 5.5 GiB fleet-wide (other nodes contributed 3.5 GiB).
        user = {"username": "carol", "usedBytes": int(5.5 * GIB), "quotaGb": 5}
        self.assertEqual(enforce._over_quota(user), "quota")

    def test_long_running_node_no_drift(self) -> None:
        """Many accrue() calls simulating multi-day uptime don't over-block."""
        # Simulate 30 days * 96 beats/day of tiny deltas ~= 288 MiB total real.
        for _ in range(30 * 96):
            enforce.accrue({"dave": 100 * 1024})  # 100 KiB per beat
        real_bytes = 30 * 96 * 100 * 1024  # ~281 MiB
        # Panel eventually catches up and reports the same real total.
        user = {"username": "dave", "usedBytes": real_bytes, "quotaGb": 1}  # 1 GiB quota
        # Real usage well under 1 GiB -> must NOT block despite long uptime.
        self.assertEqual(enforce._over_quota(user), "")
        # And the effective total used for the check is real_bytes, not 2x.
        row = enforce._state["dave"]
        self.assertEqual(row["totalBytes"], real_bytes)
        self.assertEqual(max(user["usedBytes"], row["totalBytes"]), real_bytes)

    def test_daily_quota_unaffected_by_carry(self) -> None:
        enforce.accrue({"eve": 2 * GIB})
        # Huge carry from panel must NOT contaminate the daily check.
        user = {"username": "eve", "usedBytes": 999 * GIB, "quotaGb": 0, "dailyQuotaGb": 5}
        self.assertEqual(enforce._over_quota(user), "")
        # Push dayBytes over daily quota.
        enforce.accrue({"eve": 4 * GIB})  # total day now 6 GiB
        self.assertEqual(enforce._over_quota(user), "daily-quota")

    def test_panel_status_blocks_and_manual_unsuspend_releases(self) -> None:
        suspended = {"accountId": "a1", "username": "alice", "status": "suspended"}
        keep, blocked = enforce.filter_active([suspended])
        self.assertEqual(keep, [])
        self.assertEqual(blocked, {"alice": "suspended"})

        active = {**suspended, "status": "active", "blockedReason": None}
        keep, blocked = enforce.filter_active([active])
        self.assertEqual(keep, [active])
        self.assertEqual(blocked, {})


if __name__ == "__main__":
    unittest.main()
